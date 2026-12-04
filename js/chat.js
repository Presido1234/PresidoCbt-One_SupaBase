(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (value) => window.escapeHtml ? window.escapeHtml(value) : String(value ?? '');
  const db = () => window.supabase;

  let me = null;
  let currentPeer = null;
  let channel = null;
  let conversations = [];

  async function currentUser() {
    const cached = window.cbtAdminUser || JSON.parse(localStorage.getItem('user') || 'null');
    if (cached?.id) return cached;
    try { const { data: { user } } = await db().auth.getUser(); return user; } catch { return null; }
  }

  async function blockDuringExam() {
    if (window.cbtInteractions?.blockDuringExam) return window.cbtInteractions.blockDuringExam();
  }

  function initials(name = '') {
    return name.trim().split(/\s+/).slice(0, 2).map((p) => p[0] || '').join('').toUpperCase() || 'ST';
  }

  function avatarHtml(profile, size = 40) {
    if (window.cbtSocial?.avatarHtml) return window.cbtSocial.avatarHtml(profile, size);
    const url = profile?.avatar_url;
    return `<span class="avatar" style="width:${size}px;height:${size}px">${url ? `<img src="${esc(url)}" alt="" />` : `<span class="avatar-initials">${esc(initials(profile?.full_name))}</span>`}</span>`;
  }

  async function profileFor(id) {
    if (window.cbtSocial?.profileById) return window.cbtSocial.profileById(id);
    const { data } = await db().from('public_profiles').select('*').eq('id', id).maybeSingle();
    return data;
  }

  async function fetchFriends() {
    if (window.cbtSocial?.listFriends) return window.cbtSocial.listFriends();
    return [];
  }

  async function listConversations() {
    const { data: msgs } = await db().from('messages').select('*')
      .or(`sender_id.eq.${me.id},receiver_id.eq.${me.id}`).order('created_at', { ascending: false });
    const friends = await fetchFriends();
    const profileMap = new Map(friends.map((f) => [f.id, f.profile]));
    const map = new Map();

    for (const m of msgs || []) {
      const peer = m.sender_id === me.id ? m.receiver_id : m.sender_id;
      const cur = map.get(peer) || { peer, last: null, unread: 0 };
      if (!cur.last) cur.last = m;
      if (m.receiver_id === me.id && !m.is_read) cur.unread += 1;
      map.set(peer, cur);
    }
    for (const f of friends) {
      if (!map.has(f.id)) map.set(f.id, { peer: f.id, last: null, unread: 0 });
      if (f.profile) profileMap.set(f.id, f.profile);
    }

    const peers = [...map.values()];
    for (const c of peers) {
      if (!profileMap.has(c.peer)) profileMap.set(c.peer, await profileFor(c.peer));
      c.profile = profileMap.get(c.peer) || null;
    }
    peers.sort((a, b) => {
      const ta = a.last ? new Date(a.last.created_at).getTime() : 0;
      const tb = b.last ? new Date(b.last.created_at).getTime() : 0;
      return tb - ta;
    });
    return peers;
  }

  async function renderConversations() {
    const list = $('conversation-list');
    if (!list) return;
    conversations = await listConversations();
    list.innerHTML = conversations.map((c) => `
      <button type="button" class="conversation${c.peer === currentPeer ? ' active' : ''}" data-peer="${esc(c.peer)}">
        ${avatarHtml(c.profile, 44)}
        <span class="conversation-meta">
          <strong>${esc(c.profile?.full_name || 'User')}</strong>
          <small class="muted">${c.last ? esc((c.last.sender_id === me.id ? 'You: ' : '') + c.last.body.slice(0, 42)) : 'Start chatting'}</small>
        </span>
        ${c.unread ? `<span class="notification-count">${c.unread}</span>` : ''}
      </button>`).join('') || '<p class="muted">No friends yet. Add friends to start chatting.</p>';
    list.querySelectorAll('[data-peer]').forEach((btn) => btn.addEventListener('click', () => openConversation(btn.dataset.peer)));
  }

  async function loadThread(peer) {
    const { data } = await db().from('messages').select('*')
      .or(`and(sender_id.eq.${me.id},receiver_id.eq.${peer}),and(sender_id.eq.${peer},receiver_id.eq.${me.id})`)
      .order('created_at');
    return data || [];
  }

  function renderThread(peer, messages, profile) {
    const box = $('thread-messages');
    if (!box) return;
    box.innerHTML = messages.map((m) => messageBubble(m)).join('') || '<p class="muted">No messages yet. Say hello!</p>';
    const header = $('thread-header');
    if (header) header.innerHTML = `${avatarHtml(profile, 40)}<div><strong>${esc(profile?.full_name || 'User')}</strong></div>`;
    scrollThread();
  }

  function messageBubble(m) {
    const mine = m.sender_id === me.id;
    return `
      <div class="message-row ${mine ? 'mine' : 'theirs'}" data-msg="${esc(m.id)}">
        <div class="message-bubble">
          <p>${esc(m.body)}</p>
          <small>${new Date(m.created_at).toLocaleString()}${mine ? (m.is_read ? ' · Seen' : ' · Sent') : ''}</small>
        </div>
      </div>`;
  }

  function appendMessage(m) {
    const box = $('thread-messages');
    if (!box) return;
    if (box.querySelector(`[data-msg="${m.id}"]`)) return;
    const empty = box.querySelector('.muted');
    if (empty && !box.querySelector('.message-row')) empty.remove();
    box.insertAdjacentHTML('beforeend', messageBubble(m));
    scrollThread();
  }

  function scrollThread() {
    const box = $('thread-messages');
    if (box) box.scrollTop = box.scrollHeight;
  }

  async function markRead(peer) {
    if (!me) return;
    await db().from('messages').update({ is_read: true, read_at: new Date().toISOString() })
      .eq('receiver_id', me.id).eq('sender_id', peer).eq('is_read', false);
    updateUnreadBadge();
  }

  async function updateUnreadBadge() {
    const badge = $('chat-unread');
    if (!badge || !me) return;
    const { count } = await db().from('messages').select('id', { count: 'exact', head: true }).eq('receiver_id', me.id).eq('is_read', false);
    badge.textContent = count || 0; badge.hidden = !count;
  }

  async function openConversation(peer) {
    currentPeer = peer;
    const profile = await profileFor(peer);
    const messages = await loadThread(peer);
    renderThread(peer, messages, profile);
    $('thread-section')?.removeAttribute('hidden');
    await markRead(peer);
    renderConversations();
    $('message-input')?.focus();
  }

  async function sendMessage(body) {
    if (!currentPeer) return;
    await blockDuringExam();
    const { error } = await db().from('messages').insert([{ sender_id: me.id, receiver_id: currentPeer, body }]);
    if (error) throw error;
  }

  function onRealtime(payload) {
    const m = payload.new || payload.old;
    if (!m) return;
    if (payload.eventType === 'INSERT') {
      const involvesMe = m.sender_id === me.id || m.receiver_id === me.id;
      const inOpen = currentPeer && ((m.sender_id === me.id && m.receiver_id === currentPeer) || (m.sender_id === currentPeer && m.receiver_id === me.id));
      if (involvesMe && inOpen) appendMessage(m);
      if (m.receiver_id === me.id && inOpen) markRead(currentPeer);
    }
    if (payload.eventType === 'UPDATE') {
      const el = $('thread-messages')?.querySelector(`[data-msg="${m.id}"]`);
      if (el) el.outerHTML = messageBubble(m);
    }
    updateUnreadBadge();
    renderConversations();
  }

  function subscribeRealtime() {
    if (!me) return;
    channel = db().channel(`chat-${me.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages' }, onRealtime)
      .subscribe();
  }

  async function initChatPage() {
    me = await window.cbtAuth?.initAuth?.();
    if (!me) { location.href = window.cbtAuth.loginPath(); return; }

    renderConversations();
    updateUnreadBadge();
    subscribeRealtime();

    $('message-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = $('message-input');
      const body = input.value.trim();
      if (!body || !currentPeer) return;
      try { await sendMessage(body); input.value = ''; }
      catch (e) { window.showToast?.(e.message || 'Could not send.', 'error'); }
    });

    $('friend-search-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const results = await window.cbtSocial.searchUsers($('friend-search-input').value);
      const box = $('friend-search-results');
      box.innerHTML = results.map((p) => `
        <article class="friend-card">
          <a class="post-author" href="profile.html?id=${esc(p.id)}">${avatarHtml(p, 40)}<strong>${esc(p.full_name || 'User')}</strong></a>
          <span class="friend-actions"><button type="button" class="button primary sm" data-add="${esc(p.id)}">Add Friend</button><button type="button" class="button secondary sm" data-chat="${esc(p.id)}">Message</button></span>
        </article>`).join('') || '<p class="muted">No users found.</p>';
      box.querySelectorAll('[data-add]').forEach((btn) => btn.addEventListener('click', async () => {
        try { await window.cbtSocial.sendFriendRequest(btn.dataset.add); window.showToast?.('Friend request sent.', 'success'); btn.disabled = true; btn.textContent = 'Requested'; }
        catch (e) { window.showToast?.(e.message || 'Could not send.', 'error'); }
      }));
      box.querySelectorAll('[data-chat]').forEach((btn) => btn.addEventListener('click', () => openConversation(btn.dataset.chat)));
    });

    const params = new URLSearchParams(location.search);
    const withId = params.get('with');
    if (withId) openConversation(withId);
  }

  document.addEventListener('DOMContentLoaded', () => { if ($('chat-app')) initChatPage(); });

  window.cbtChat = { listConversations, openConversation, sendMessage, markRead, subscribeRealtime, updateUnreadBadge };
})();
