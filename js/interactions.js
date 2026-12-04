(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (value) => window.escapeHtml ? window.escapeHtml(value) : String(value ?? '');

  let featureCache = null;

  async function db() {
    return window.supabase;
  }

  async function currentUser() {
    const cached = window.cbtAdminUser || JSON.parse(localStorage.getItem('user') || 'null');
    if (cached?.id) return cached;
    try {
      const { data: { user } } = await (await db()).auth.getUser();
      return user;
    } catch {
      return null;
    }
  }

  async function isAdmin() {
    const u = await currentUser();
    return u?.role === 'admin';
  }

  async function hasActiveExam() {
    const u = await currentUser();
    if (!u) return false;
    const { data } = await (await db()).from('exam_sessions')
      .select('id').eq('student_id', u.id).eq('status', 'in_progress').limit(1);
    return !!data?.length;
  }

  async function blockDuringExam() {
    if (await hasActiveExam()) {
      throw new Error('Unavailable during an exam.');
    }
  }

  async function notifyUser(userId, type, title, body, link) {
    await (await db()).from('notifications').insert([{ user_id: userId, type, title, body, link }]);
  }

  async function isFeatureEnabled(feature) {
    try {
      if (!featureCache) {
        const { data } = await (await db()).from('feature_flags').select('feature,is_enabled');
        featureCache = Object.fromEntries((data || []).map((f) => [f.feature, f.is_enabled]));
      }
      return featureCache[feature] !== false;
    } catch {
      return true;
    }
  }

  async function renderNotifications(container) {
    const u = await currentUser();
    if (!u || !container) return;
    const { data } = await (await db()).from('notifications')
      .select('*').eq('user_id', u.id).order('created_at', { ascending: false }).limit(50);
    container.innerHTML = (data || []).map((n) => `
      <article class="notification-item${n.is_read ? '' : ' unread'}" data-id="${esc(n.id)}" tabindex="0" role="button">
        <strong>${esc(n.title)}</strong>
        <p>${esc(n.body || '')}</p>
        <small>${esc(n.type)} · ${new Date(n.created_at).toLocaleString()}</small>
        ${n.link ? `<a class="notification-link" href="${esc(n.link)}">Open</a>` : ''}
      </article>`).join('') || '<p class="muted">No notifications.</p>';
    container.querySelectorAll('.notification-item').forEach((item) => {
      item.addEventListener('click', (event) => {
        if (event.target.closest('a')) return;
        markRead(item.dataset.id, container);
      });
    });
  }

  async function updateBadge() {
    const u = await currentUser();
    const badge = document.querySelector('.notification-count');
    if (!u || !badge) return;
    const { count } = await (await db()).from('notifications')
      .select('id', { count: 'exact', head: true }).eq('user_id', u.id).eq('is_read', false);
    badge.textContent = count || 0;
    badge.hidden = !count;
  }

  async function markRead(id, container) {
    const u = await currentUser();
    if (!u || !id) return;
    await (await db()).from('notifications').update({ is_read: true }).eq('id', id).eq('user_id', u.id);
    updateBadge();
    if (container) renderNotifications(container);
  }

  async function markAllRead() {
    const u = await currentUser();
    if (!u) return;
    await (await db()).from('notifications').update({ is_read: true }).eq('user_id', u.id).eq('is_read', false);
    updateBadge();
    renderNotifications($('notifications-list') || $('notifications-page-list'));
  }

  async function renderAnnouncements(container) {
    if (!container) return;
    const { data } = await (await db()).from('announcements')
      .select('*').order('pinned', { ascending: false }).order('created_at', { ascending: false }).limit(20);
    const now = new Date();
    const active = (data || []).filter((a) => !a.expires_at || new Date(a.expires_at) > now);
    container.innerHTML = active.map((a) => `
      <article class="announcement-card${a.pinned ? ' pinned' : ''}">
        <h3>${esc(a.title)}</h3>
        <p>${esc(a.body)}</p>
        <small>${a.pinned ? 'Pinned · ' : ''}${new Date(a.created_at).toLocaleDateString()}</small>
      </article>`).join('') || '<p class="muted">No announcements.</p>';
  }

  async function publishAnnouncement({ title, body, audience_type, audience_id, pinned, expires_at }) {
    await blockDuringExam();
    const u = await currentUser();
    const { error } = await (await db()).from('announcements').insert([{
      admin_id: u.id, title, body,
      audience_type: audience_type || 'all',
      audience_id: audience_id || null,
      pinned: !!pinned,
      expires_at: expires_at || null,
    }]);
    if (error) throw error;
  }

  async function openTicket({ category, subject, message }) {
    await blockDuringExam();
    const u = await currentUser();
    const { data: ticket, error } = await (await db()).from('tickets').insert([{
      user_id: u.id, category, subject, status: 'open', priority: 'normal',
    }]).select().single();
    if (error) throw error;
    const { error: messageError } = await (await db()).from('ticket_messages')
      .insert([{ ticket_id: ticket.id, sender_id: u.id, message }]);
    if (messageError) throw messageError;
    return ticket;
  }

  async function replyTicket(ticketId, message) {
    const u = await currentUser();
    const { error } = await (await db()).from('ticket_messages')
      .insert([{ ticket_id: ticketId, sender_id: u.id, message }]);
    if (error) throw error;
  }

  async function setTicketStatus(ticketId, status) {
    const { error } = await (await db()).from('tickets').update({
      status, closed_at: status === 'resolved' ? new Date().toISOString() : null,
    }).eq('id', ticketId);
    if (error) throw error;
  }

  function ticketCard(ticket, adminView) {
    return `
      <article class="ticket-card" data-ticket="${esc(ticket.id)}">
        <div class="ticket-head">
          <strong>${esc(ticket.subject)}</strong>
          <span class="badge">${esc(ticket.status)}</span>
        </div>
        <p class="muted">${esc(ticket.category)} · ${new Date(ticket.created_at).toLocaleString()}</p>
        <div class="ticket-thread" data-thread="${esc(ticket.id)}"><p class="muted">Loading…</p></div>
        <form class="ticket-reply-form" data-ticket="${esc(ticket.id)}">
          <textarea name="message" rows="2" maxlength="1000" placeholder="Write a reply…" required></textarea>
          <button type="submit" class="button secondary">Reply</button>
        </form>
        ${adminView ? `
        <div class="ticket-actions">
          <button type="button" class="button ghost" data-status="open" data-ticket="${esc(ticket.id)}">Open</button>
          <button type="button" class="button ghost" data-status="in_progress" data-ticket="${esc(ticket.id)}">In Progress</button>
          <button type="button" class="button primary" data-status="resolved" data-ticket="${esc(ticket.id)}">Resolved</button>
        </div>` : ''}
      </article>`;
  }

  async function loadThread(ticketId, container) {
    const { data } = await (await db()).from('ticket_messages')
      .select('*').eq('ticket_id', ticketId).order('created_at');
    container.innerHTML = (data || []).map((m) => `
      <div class="ticket-message">
        <p>${esc(m.message)}</p>
        <small>${new Date(m.created_at).toLocaleString()}</small>
      </div>`).join('') || '<p class="muted">No messages.</p>';
  }

  async function wireTicketCards(container, adminView, reload) {
    await Promise.all([...container.querySelectorAll('.ticket-thread')].map((thread) =>
      loadThread(thread.dataset.thread, thread)));
    container.querySelectorAll('.ticket-reply-form').forEach((form) => {
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const message = form.elements.message.value.trim();
        if (!message) return;
        try {
          await replyTicket(form.dataset.ticket, message);
          form.reset();
          window.showToast?.('Reply sent.', 'success');
          reload();
        } catch (error) {
          window.showToast?.(error.message || 'Could not send reply.', 'error');
        }
      });
    });
    if (adminView) {
      container.querySelectorAll('[data-status]').forEach((button) => {
        button.addEventListener('click', async () => {
          try {
            await setTicketStatus(button.dataset.ticket, button.dataset.status);
            window.showToast?.('Ticket updated.', 'success');
            reload();
          } catch (error) {
            window.showToast?.(error.message || 'Could not update ticket.', 'error');
          }
        });
      });
    }
  }

  async function renderMyTickets(container) {
    const u = await currentUser();
    if (!u || !container) return;
    const { data } = await (await db()).from('tickets')
      .select('*').eq('user_id', u.id).order('created_at', { ascending: false }).limit(20);
    container.innerHTML = (data || []).map((t) => ticketCard(t, false)).join('') || '<p class="muted">No tickets yet.</p>';
    await wireTicketCards(container, false, () => renderMyTickets(container));
  }

  async function renderTicketThread(ticketId, container) {
    if (!container) return;
    await loadThread(ticketId, container);
  }

  async function renderAdminTickets(container) {
    if (!container) return;
    if (!(await isAdmin())) { container.innerHTML = '<p class="muted">Administrator access required.</p>'; return; }
    const { data } = await (await db()).from('tickets')
      .select('*').order('created_at', { ascending: false }).limit(50);
    container.innerHTML = (data || []).map((t) => ticketCard(t, true)).join('') || '<p class="muted">No tickets.</p>';
    await wireTicketCards(container, true, () => renderAdminTickets(container));
  }

  async function renderFeatureFlags(container) {
    if (!container) return;
    const { data } = await (await db()).from('feature_flags').select('*').order('feature');
    container.innerHTML = (data || []).map((f) => `
      <label class="feature-flag">
        <input type="checkbox" data-feature="${esc(f.feature)}" ${f.is_enabled ? 'checked' : ''} />
        ${esc(f.feature)}
      </label>`).join('');
    container.querySelectorAll('input[data-feature]').forEach((input) => {
      input.addEventListener('change', async () => {
        await (await db()).from('feature_flags').update({ is_enabled: input.checked }).eq('feature', input.dataset.feature);
        featureCache = null;
      });
    });
  }

  function injectBell() {
    const actions = document.querySelector('.nav-actions');
    if (!actions || actions.querySelector('.notification-bell')) return;
    const bell = document.createElement('button');
    bell.type = 'button';
    bell.className = 'button ghost notification-bell';
    bell.setAttribute('aria-label', 'Notifications');
    bell.innerHTML = 'Notifications <span class="notification-count" hidden>0</span>';
    bell.addEventListener('click', () => {
      const panel = $('notifications-panel') || document.body.appendChild(Object.assign(document.createElement('section'), { id: 'notifications-panel', className: 'card notifications-panel' }));
      panel.innerHTML = `
        <div class="card-header">
          <h3>Notifications</h3>
          <span>
            <a class="button ghost" href="notifications.html">View all</a>
            <button type="button" class="button secondary" id="mark-all-read">Mark all as read</button>
          </span>
        </div>
        <div id="notifications-list"></div>`;
      $('mark-all-read')?.addEventListener('click', markAllRead);
      renderNotifications($('notifications-list'));
    });
    actions.insertBefore(bell, actions.lastElementChild);
  }

  function initSupportForm() {
    const form = $('support-ticket-form');
    if (!form) return;
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form).entries());
      try {
        await openTicket(data);
        form.reset();
        window.showToast?.('Ticket submitted.', 'success');
        renderMyTickets($('my-tickets-list'));
        renderAdminTickets($('admin-tickets-list'));
      } catch (error) {
        window.showToast?.(error.message || 'Could not submit ticket.', 'error');
      }
    });
  }

  function initAnnouncementForm() {
    const form = $('announcement-form');
    if (!form) return;
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form).entries());
      try {
        await publishAnnouncement({
          title: data.title,
          body: data.body,
          audience_type: data.audience_type,
          audience_id: data.audience_id,
          pinned: data.pinned === 'on' || data.pinned === 'true',
          expires_at: data.expires_at ? new Date(data.expires_at).toISOString() : null,
        });
        form.reset();
        window.showToast?.('Announcement published.', 'success');
        renderAnnouncements($('announcements-list'));
      } catch (error) {
        window.showToast?.(error.message || 'Could not publish announcement.', 'error');
      }
    });
  }

  async function initInteractions() {
    try { await window.cbtAuth?.initAuth?.(); } catch { }
    injectBell();
    initSupportForm();
    initAnnouncementForm();
    const announcementsOn = await isFeatureEnabled('announcements');
    if (!announcementsOn) { const el = $('announcements-list'); if (el) el.innerHTML = ''; }
    await updateBadge();
    if (announcementsOn) await renderAnnouncements($('announcements-list'));
    await renderMyTickets($('my-tickets-list'));
    await renderAdminTickets($('admin-tickets-list'));
    await renderFeatureFlags($('feature-flags-list'));
    if (!$('notifications-list') && $('notifications-page-list')) await renderNotifications($('notifications-page-list'));
    setInterval(updateBadge, 45000);
  }

  document.addEventListener('DOMContentLoaded', initInteractions);

  window.cbtInteractions = {
    hasActiveExam, blockDuringExam, notifyUser, isFeatureEnabled,
    renderNotifications, updateBadge, markRead, markAllRead,
    renderAnnouncements, publishAnnouncement,
    openTicket, replyTicket, setTicketStatus,
    renderMyTickets, renderTicketThread, renderAdminTickets, renderFeatureFlags,
  };
})();
