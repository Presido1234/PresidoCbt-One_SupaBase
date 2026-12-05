(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (value) => window.escapeHtml ? window.escapeHtml(value) : String(value ?? '');
  const db = () => window.supabase;

  async function currentUser() {
    const cached = window.cbtAdminUser || JSON.parse(localStorage.getItem('user') || 'null');
    if (cached?.id) return cached;
    try {
      const { data: { user } } = await db().auth.getUser();
      return user;
    } catch {
      return null;
    }
  }

  async function blockDuringExam() {
    if (window.cbtInteractions?.blockDuringExam) return window.cbtInteractions.blockDuringExam();
  }

  function initials(name = '') {
    return name.trim().split(/\s+/).slice(0, 2).map((p) => p[0] || '').join('').toUpperCase() || 'ST';
  }

  function avatarHtml(profile, size = 40) {
    const name = profile?.full_name || '';
    const url = profile?.avatar_url;
    const inner = url
      ? `<img src="${esc(url)}" alt="${esc(name)}" loading="lazy" />`
      : `<span class="avatar-initials">${esc(initials(name))}</span>`;
    return `<span class="avatar" style="width:${size}px;height:${size}px" aria-hidden="true">${inner}</span>`;
  }

  async function uploadImage(bucket, file) {
    const u = await currentUser();
    const path = `${u.id}/${crypto.randomUUID()}`;
    const { error } = await db().storage.from(bucket).upload(path, file, { contentType: file.type });
    if (error) throw error;
    return db().storage.from(bucket).getPublicUrl(path).data.publicUrl;
  }

  async function updateMyProfile({ full_name = null, avatar_url = null, clear_avatar = false } = {}) {
    const { error } = await db().rpc('update_my_profile', {
      p_full_name: full_name, p_avatar_url: avatar_url, p_clear_avatar: clear_avatar,
    });
    if (error) throw error;
    const cached = JSON.parse(localStorage.getItem('user') || 'null');
    if (cached) {
      if (full_name !== null) cached.full_name = full_name;
      if (clear_avatar) cached.avatar_url = null;
      else if (avatar_url !== null) cached.avatar_url = avatar_url;
      localStorage.setItem('user', JSON.stringify(cached));
    }
  }

  async function uploadAvatar(file) {
    const url = await uploadImage('avatars', file);
    await updateMyProfile({ avatar_url: url });
    return url;
  }

  async function removeAvatar() {
    await updateMyProfile({ clear_avatar: true });
  }

  async function profileById(id) {
    const { data } = await db().from('public_profiles').select('*').eq('id', id).maybeSingle();
    return data;
  }

  async function fetchProfiles(ids) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return {};
    const { data } = await db().from('public_profiles').select('*').in('id', unique);
    return Object.fromEntries((data || []).map((p) => [p.id, p]));
  }

  async function searchUsers(query) {
    const u = await currentUser();
    const term = String(query || '').trim();
    if (!term) return [];
    const { data } = await db().from('public_profiles').select('*').ilike('full_name', `%${term}%`).limit(20);
    return (data || []).filter((p) => p.id !== u?.id);
  }

  async function listSuggestedUsers(limit = 12) {
    const u = await currentUser();
    let query = db().from('public_profiles').select('*').order('full_name', { ascending: true }).limit(limit);
    if (u?.id) query = query.neq('id', u.id);
    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  }

  async function friendshipWith(otherId) {
    const u = await currentUser();
    if (!u) return null;
    const { data } = await db().from('friendships').select('*')
      .or(`and(requester_id.eq.${u.id},addressee_id.eq.${otherId}),and(requester_id.eq.${otherId},addressee_id.eq.${u.id})`)
      .limit(1);
    return data?.[0] || null;
  }

  async function sendFriendRequest(addresseeId) {
    await blockDuringExam();
    const u = await currentUser();
    const { error } = await db().from('friendships').insert([{ requester_id: u.id, addressee_id: addresseeId, status: 'pending' }]);
    if (error) throw error;
  }

  async function respondFriendRequest(id, accept) {
    await blockDuringExam();
    const { error } = await db().from('friendships')
      .update({ status: accept ? 'accepted' : 'rejected', updated_at: new Date().toISOString() }).eq('id', id);
    if (error) throw error;
  }

  async function cancelFriendRequest(id) {
    const { error } = await db().from('friendships').delete().eq('id', id);
    if (error) throw error;
  }

  async function unfriend(id) {
    const { error } = await db().from('friendships').delete().eq('id', id);
    if (error) throw error;
  }

  async function listIncomingRequests() {
    const u = await currentUser();
    const { data } = await db().from('friendships').select('*').eq('addressee_id', u.id).eq('status', 'pending').order('created_at', { ascending: false });
    const profiles = await fetchProfiles((data || []).map((f) => f.requester_id));
    return (data || []).map((f) => ({ ...f, profile: profiles[f.requester_id] }));
  }

  async function listOutgoingRequests() {
    const u = await currentUser();
    const { data } = await db().from('friendships').select('*').eq('requester_id', u.id).eq('status', 'pending').order('created_at', { ascending: false });
    const profiles = await fetchProfiles((data || []).map((f) => f.addressee_id));
    return (data || []).map((f) => ({ ...f, profile: profiles[f.addressee_id] }));
  }

  async function listFriends() {
    const u = await currentUser();
    const { data } = await db().from('friendships').select('*').eq('status', 'accepted')
      .or(`requester_id.eq.${u.id},addressee_id.eq.${u.id}`).order('updated_at', { ascending: false });
    const rows = data || [];
    const otherIds = rows.map((f) => (f.requester_id === u.id ? f.addressee_id : f.requester_id));
    const profiles = await fetchProfiles(otherIds);
    return rows.map((f) => {
      const otherId = f.requester_id === u.id ? f.addressee_id : f.requester_id;
      return { friendshipId: f.id, id: otherId, profile: profiles[otherId] };
    });
  }

  async function hydratePosts(posts) {
    if (!posts.length) return [];
    const u = await currentUser();
    const ids = posts.map((p) => p.id);
    const authors = await fetchProfiles(posts.map((p) => p.author_id));
    const { data: likes } = await db().from('post_likes').select('post_id,user_id').in('post_id', ids);
    const { data: comments } = await db().from('post_comments').select('post_id').in('post_id', ids);
    const myId = u?.id;
    return posts.map((p) => {
      const postLikes = (likes || []).filter((l) => l.post_id === p.id);
      return {
        ...p,
        author: authors[p.author_id] || null,
        like_count: postLikes.length,
        comment_count: (comments || []).filter((c) => c.post_id === p.id).length,
        liked: myId ? postLikes.some((l) => l.user_id === myId) : false,
      };
    });
  }

  async function createPost({ body, imageFile = null, visibility = 'friends' } = {}) {
    await blockDuringExam();
    const u = await currentUser();
    let image_url = null;
    if (imageFile) image_url = await uploadImage('post-images', imageFile);
    const { error } = await db().from('posts').insert([{ author_id: u.id, body, image_url, visibility }]);
    if (error) throw error;
  }

  async function deletePost(id) {
    const { error } = await db().from('posts').delete().eq('id', id);
    if (error) throw error;
  }

  async function listFeed(limit = 50) {
    const { data } = await db().from('posts').select('*').order('created_at', { ascending: false }).limit(limit);
    return hydratePosts(data || []);
  }

  async function listUserPosts(userId, limit = 50) {
    const { data } = await db().from('posts').select('*').eq('author_id', userId).order('created_at', { ascending: false }).limit(limit);
    return hydratePosts(data || []);
  }

  async function toggleLike(postId) {
    await blockDuringExam();
    const u = await currentUser();
    const { data: existing } = await db().from('post_likes').select('post_id').eq('post_id', postId).eq('user_id', u.id).maybeSingle();
    if (existing) {
      const { error } = await db().from('post_likes').delete().eq('post_id', postId).eq('user_id', u.id);
      if (error) throw error;
    } else {
      const { error } = await db().from('post_likes').insert([{ post_id: postId, user_id: u.id }]);
      if (error) throw error;
    }
  }

  async function listComments(postId) {
    const { data } = await db().from('post_comments').select('*').eq('post_id', postId).order('created_at');
    const authors = await fetchProfiles((data || []).map((c) => c.author_id));
    return (data || []).map((c) => ({ ...c, author: authors[c.author_id] || null }));
  }

  async function addComment(postId, body) {
    await blockDuringExam();
    const u = await currentUser();
    const { error } = await db().from('post_comments').insert([{ post_id: postId, author_id: u.id, body }]);
    if (error) throw error;
  }

  async function deleteComment(id) {
    const { error } = await db().from('post_comments').delete().eq('id', id);
    if (error) throw error;
  }

  const REPORT_REASONS = ['spam', 'abuse', 'cheating_help', 'inappropriate', 'other'];

  async function reportContent(targetType, targetId, reason, details = null) {
    await blockDuringExam();
    const u = await currentUser();
    const { error } = await db().from('reports').insert([{
      reporter_id: u.id, target_type: targetType, target_id: targetId, reason, details,
    }]);
    if (error) throw error;
  }

  async function reportPost(postId, reason, details) {
    return reportContent('post', postId, reason, details);
  }

  async function listReports() {
    const { data } = await db().from('reports').select('*').order('created_at', { ascending: false }).limit(100);
    return data || [];
  }

  async function setReportStatus(id, status) {
    const { error } = await db().from('reports').update({ status, handled_at: new Date().toISOString() }).eq('id', id);
    if (error) throw error;
  }

  async function renderAdminReports(container) {
    if (!container) return;
    await currentUser();
    const reports = await listReports();
    container.innerHTML = reports.map((r) => `
      <article class="ticket-card" data-report="${esc(r.id)}">
        <div class="ticket-head"><strong>${esc(r.target_type)} · ${esc(r.reason)}</strong><span class="badge">${esc(r.status)}</span></div>
        <p class="muted">Target ${esc(r.target_id)} · ${new Date(r.created_at).toLocaleString()}</p>
        ${r.details ? `<p>${esc(r.details)}</p>` : ''}
        ${r.status === 'open' ? `
        <div class="ticket-actions">
          <button type="button" class="button ghost" data-dismiss="${esc(r.id)}">Dismiss</button>
          ${r.target_type === 'post' ? `<button type="button" class="button danger" data-delete-target="${esc(r.target_id)}" data-report-id="${esc(r.id)}">Delete post</button>` : ''}
          <button type="button" class="button primary" data-actioned="${esc(r.id)}">Mark actioned</button>
        </div>` : ''}
      </article>`).join('') || '<p class="muted">No reports.</p>';
    container.querySelectorAll('[data-dismiss]').forEach((b) => b.addEventListener('click', async () => { await setReportStatus(b.dataset.dismiss, 'dismissed'); renderAdminReports(container); }));
    container.querySelectorAll('[data-actioned]').forEach((b) => b.addEventListener('click', async () => { await setReportStatus(b.dataset.actioned, 'actioned'); renderAdminReports(container); }));
    container.querySelectorAll('[data-delete-target]').forEach((b) => b.addEventListener('click', async () => {
      try { await deletePost(b.dataset.deleteTarget); await setReportStatus(b.dataset.reportId, 'actioned'); renderAdminReports(container); }
      catch (e) { window.showToast?.(e.message || 'Could not delete.', 'error'); }
    }));
  }

  function renderPost(post, currentUserId) {
    const canDelete = currentUserId && (post.author_id === currentUserId);
    return `
      <article class="post-card" data-post="${esc(post.id)}">
        <header class="post-head">
          <a class="post-author" href="profile.html?id=${esc(post.author_id)}">
            ${avatarHtml(post.author, 40)}
            <strong>${esc(post.author?.full_name || 'User')}</strong>
          </a>
          <span class="muted small">${new Date(post.created_at).toLocaleString()}${post.visibility === 'public' ? ' · Public' : ' · Friends'}</span>
        </header>
        <div class="post-body">${esc(post.body)}</div>
        ${post.image_url ? `<img class="post-image" src="${esc(post.image_url)}" alt="" loading="lazy" />` : ''}
        <div class="post-actions">
          <button type="button" class="button ghost" data-like="${esc(post.id)}">${post.liked ? 'Unlike' : 'Like'} · ${post.like_count}</button>
          <button type="button" class="button ghost" data-toggle-comments="${esc(post.id)}">Comments · ${post.comment_count}</button>
          ${canDelete ? `<button type="button" class="button ghost danger" data-delete-post="${esc(post.id)}">Delete</button>` : `<button type="button" class="button ghost" data-report-post="${esc(post.id)}">Report</button>`}
        </div>
        <div class="post-comments" data-comments="${esc(post.id)}" hidden></div>
        <form class="comment-form" data-post="${esc(post.id)}" hidden>
          <input name="body" maxlength="1000" placeholder="Write a comment…" required />
          <button type="submit" class="button secondary">Comment</button>
        </form>
      </article>`;
  }

  async function renderFeed(container) {
    if (!container) return;
    const u = await currentUser();
    const posts = await listFeed();
    container.innerHTML = posts.map((p) => renderPost(p, u?.id)).join('') || '<p class="muted">No posts yet. Be the first to post!</p>';
    wirePostEvents(container);
  }

  function wirePostEvents(container, reload = () => renderFeed(container)) {
    container.querySelectorAll('[data-like]').forEach((btn) => btn.addEventListener('click', async () => {
      try { await toggleLike(btn.dataset.like); reload(); } catch (e) { window.showToast?.(e.message || 'Could not update like.', 'error'); }
    }));
    container.querySelectorAll('[data-delete-post]').forEach((btn) => btn.addEventListener('click', async () => {
      const ok = window.confirmDialog ? await window.confirmDialog({ title: 'Delete post?', message: 'This cannot be undone.', confirmText: 'Delete' }) : confirm('Delete post?');
      if (!ok) return;
      try { await deletePost(btn.dataset.deletePost); reload(); } catch (e) { window.showToast?.(e.message || 'Could not delete.', 'error'); }
    }));
    container.querySelectorAll('[data-report-post]').forEach((btn) => btn.addEventListener('click', async () => {
      const reason = (window.prompt('Report reason: spam, abuse, cheating_help, inappropriate, other', 'other') || '').trim().toLowerCase();
      if (!reason) return;
      if (!REPORT_REASONS.includes(reason)) { window.showToast?.('Unknown reason.', 'error'); return; }
      try { await reportPost(btn.dataset.reportPost, reason); window.showToast?.('Report submitted.', 'success'); }
      catch (e) { window.showToast?.(e.message || 'Could not report.', 'error'); }
    }));
    container.querySelectorAll('[data-toggle-comments]').forEach((btn) => btn.addEventListener('click', async () => {
      const id = btn.dataset.toggleComments;
      const box = container.querySelector(`[data-comments="${id}"]`);
      const form = container.querySelector(`.comment-form[data-post="${id}"]`);
      const show = box.hidden;
      box.hidden = !show; form.hidden = !show;
      if (show) await loadComments(id, box);
    }));
    container.querySelectorAll('.comment-form').forEach((form) => form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const body = form.elements.body.value.trim();
      if (!body) return;
      try {
        await addComment(form.dataset.post, body);
        form.reset();
        await loadComments(form.dataset.post, container.querySelector(`[data-comments="${form.dataset.post}"]`));
      } catch (e) { window.showToast?.(e.message || 'Could not comment.', 'error'); }
    }));
  }

  async function loadComments(postId, box) {
    const u = await currentUser();
    const comments = await listComments(postId);
    box.innerHTML = comments.map((c) => `
      <div class="comment">
        ${avatarHtml(c.author, 28)}
        <div><strong>${esc(c.author?.full_name || 'User')}</strong> <span class="muted small">${new Date(c.created_at).toLocaleString()}</span><p>${esc(c.body)}</p></div>
      </div>`).join('') || '<p class="muted small">No comments yet.</p>';
  }

  async function renderFriends(container) {
    if (!container) return;
    const friends = await listFriends();
    container.innerHTML = friends.map((f) => `
      <article class="friend-card" data-friendship="${esc(f.friendshipId)}">
        <a class="post-author" href="profile.html?id=${esc(f.id)}">${avatarHtml(f.profile, 40)}<strong>${esc(f.profile?.full_name || 'User')}</strong></a>
        <button type="button" class="button ghost" data-unfriend="${esc(f.friendshipId)}">Remove</button>
      </article>`).join('') || '<p class="muted">No friends yet.</p>';
    container.querySelectorAll('[data-unfriend]').forEach((btn) => btn.addEventListener('click', async () => {
      try { await unfriend(btn.dataset.unfriend); renderFriends(container); } catch (e) { window.showToast?.(e.message || 'Could not remove.', 'error'); }
    }));
  }

  async function renderRequests(incomingEl, outgoingEl) {
    if (incomingEl) {
      const incoming = await listIncomingRequests();
      incomingEl.innerHTML = incoming.map((f) => `
        <article class="friend-card" data-request="${esc(f.id)}">
          <a class="post-author" href="profile.html?id=${esc(f.requester_id)}">${avatarHtml(f.profile, 40)}<strong>${esc(f.profile?.full_name || 'User')}</strong></a>
          <span class="friend-actions">
            <button type="button" class="button primary" data-accept="${esc(f.id)}">Accept</button>
            <button type="button" class="button ghost" data-decline="${esc(f.id)}">Decline</button>
          </span>
        </article>`).join('') || '<p class="muted">No incoming requests.</p>';
      incomingEl.querySelectorAll('[data-accept]').forEach((btn) => btn.addEventListener('click', async () => { await respondFriendRequest(btn.dataset.accept, true); location.reload(); }));
      incomingEl.querySelectorAll('[data-decline]').forEach((btn) => btn.addEventListener('click', async () => { await respondFriendRequest(btn.dataset.decline, false); location.reload(); }));
    }
    if (outgoingEl) {
      const outgoing = await listOutgoingRequests();
      outgoingEl.innerHTML = outgoing.map((f) => `
        <article class="friend-card" data-request="${esc(f.id)}">
          <a class="post-author" href="profile.html?id=${esc(f.addressee_id)}">${avatarHtml(f.profile, 40)}<strong>${esc(f.profile?.full_name || 'User')}</strong></a>
          <button type="button" class="button ghost" data-cancel="${esc(f.id)}">Cancel</button>
        </article>`).join('') || '<p class="muted">No pending requests.</p>';
      outgoingEl.querySelectorAll('[data-cancel]').forEach((btn) => btn.addEventListener('click', async () => { await cancelFriendRequest(btn.dataset.cancel); location.reload(); }));
    }
  }

  async function renderPeopleResults(container, users, emptyMessage = 'No users found.') {
    if (!container) return;
    const u = await currentUser();
    const rows = await Promise.all((users || []).map(async (p) => {
      const friendship = await friendshipWith(p.id);
      return { profile: p, friendship };
    }));
    container.innerHTML = rows.map(({ profile: p, friendship }) => {
      let action = `<button type="button" class="button primary" data-add="${esc(p.id)}">Add Friend</button>`;
      if (friendship?.status === 'accepted') action = `<span class="badge">Friends</span>`;
      else if (friendship?.status === 'pending' && friendship.requester_id === u?.id) action = `<button type="button" class="button ghost" data-cancel="${esc(friendship.id)}">Requested · Cancel</button>`;
      else if (friendship?.status === 'pending' && friendship.addressee_id === u?.id) action = `<button type="button" class="button primary" data-accept="${esc(friendship.id)}">Accept</button>`;
      return `
        <article class="friend-card">
          <a class="post-author" href="profile.html?id=${esc(p.id)}">${avatarHtml(p, 40)}<strong>${esc(p.full_name || 'User')}</strong></a>
          <span class="friend-actions">${action}</span>
        </article>`;
    }).join('') || `<p class="muted">${esc(emptyMessage)}</p>`;

    container.querySelectorAll('[data-add]').forEach((btn) => btn.addEventListener('click', async () => {
      try { await sendFriendRequest(btn.dataset.add); window.showToast?.('Friend request sent.', 'success'); btn.replaceWith(Object.assign(document.createElement('span'), { className: 'badge', textContent: 'Requested' })); }
      catch (e) { window.showToast?.(e.message || 'Could not send request.', 'error'); }
    }));
    container.querySelectorAll('[data-cancel]').forEach((btn) => btn.addEventListener('click', async () => {
      try { await cancelFriendRequest(btn.dataset.cancel); window.showToast?.('Request canceled.', 'success'); btn.closest('.friend-card')?.querySelector('.friend-actions')?.replaceChildren(Object.assign(document.createElement('button'), { type:'button', className:'button primary', dataset:{ add: rows.find(r => r.friendship?.id === btn.dataset.cancel)?.profile?.id || '' }, textContent:'Add Friend' })); location.reload(); }
      catch (e) { window.showToast?.(e.message || 'Could not cancel.', 'error'); }
    }));
    container.querySelectorAll('[data-accept]').forEach((btn) => btn.addEventListener('click', async () => {
      try { await respondFriendRequest(btn.dataset.accept, true); window.showToast?.('Friend request accepted.', 'success'); btn.closest('.friend-card')?.querySelector('.friend-actions')?.replaceChildren(Object.assign(document.createElement('span'), { className:'badge', textContent:'Friends' })); }
      catch (e) { window.showToast?.(e.message || 'Could not accept.', 'error'); }
    }));
  }

  async function wirePeopleSearch(formId, inputId, resultsId) {
    const form = $(formId);
    const input = $(inputId);
    const results = $(resultsId);
    if (!form || !input || !results) return;
    const run = async () => {
      const term = input.value.trim();
      try {
        const users = term ? await searchUsers(term) : await listSuggestedUsers();
        await renderPeopleResults(results, users, term ? 'No users found.' : 'No users available yet.');
      } catch (e) {
        results.innerHTML = `<p class="muted">${esc(e.message || 'Could not load users.')}</p>`;
      }
    };
    form.addEventListener('submit', async (event) => { event.preventDefault(); await run(); });
    input.addEventListener('input', () => {
      clearTimeout(input._searchTimer);
      input._searchTimer = setTimeout(run, 300);
    });
    await run();
  }

  async function initFeedPage() {
    const user = await window.cbtAuth?.initAuth?.();
    if (!user) { location.href = window.cbtAuth.loginPath(); return; }

    const avatarImg = $('feed-avatar');
    if (avatarImg) avatarImg.outerHTML = avatarHtml(user, 40);

    const form = $('post-form');
    form?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const body = form.elements.body.value.trim();
      if (!body) return;
      const imageFile = form.elements.image?.files?.[0] || null;
      const visibility = form.elements.visibility?.value || 'friends';
      try {
        await createPost({ body, imageFile, visibility });
        form.reset();
        window.showToast?.('Posted.', 'success');
        renderFeed($('feed-list'));
      } catch (e) { window.showToast?.(e.message || 'Could not post.', 'error'); }
    });

    renderFeed($('feed-list'));
    wirePeopleSearch('feed-friend-search-form', 'feed-friend-search-input', 'feed-friend-search-results');
  }

  async function initProfilePage() {
    const user = await window.cbtAuth?.initAuth?.();
    if (!user) { location.href = window.cbtAuth.loginPath(); return; }

    const params = new URLSearchParams(location.search);
    const profileId = params.get('id') || user.id;
    const isOwn = profileId === user.id;

    const profile = await profileById(profileId);
    if (!profile) { $('profile-main').innerHTML = '<div class="empty-state"><h3>User not found.</h3></div>'; return; }

    $('profile-name').textContent = profile.full_name || 'User';
    const avatarSlot = $('profile-avatar');
    if (avatarSlot) avatarSlot.outerHTML = avatarHtml(profile, 96).replace('class="avatar"', 'class="avatar profile-avatar" id="profile-avatar"');

    if (isOwn) {
      $('profile-edit')?.removeAttribute('hidden');
      $('own-friend-management')?.removeAttribute('hidden');
      const nameInput = $('profile-name-input');
      if (nameInput) nameInput.value = profile.full_name || '';

      $('avatar-input')?.addEventListener('change', async (event) => {
        const file = event.target.files?.[0];
        if (!file) return;
        try {
          const url = await uploadAvatar(file);
          window.showToast?.('Profile picture updated.', 'success');
          const slot = document.querySelector('.profile-avatar');
          if (slot) slot.outerHTML = avatarHtml({ ...profile, full_name: profile.full_name, avatar_url: url }, 96).replace('class="avatar"', 'class="avatar profile-avatar"');
        } catch (e) { window.showToast?.(e.message || 'Upload failed.', 'error'); }
      });

      $('profile-name-form')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        const name = $('profile-name-input').value.trim();
        try { await updateMyProfile({ full_name: name }); $('profile-name').textContent = name; window.showToast?.('Saved.', 'success'); }
        catch (e) { window.showToast?.(e.message || 'Could not save.', 'error'); }
      });

      $('remove-avatar-btn')?.addEventListener('click', async () => {
        try { await removeAvatar(); location.reload(); } catch (e) { window.showToast?.(e.message || 'Could not remove.', 'error'); }
      });

      renderRequests($('incoming-requests'), $('outgoing-requests'));
      renderFriends($('friends-list'));

      wirePeopleSearch('friend-search-form', 'friend-search-input', 'friend-search-results');
    } else {
      const actions = $('profile-friend-actions');
      if (actions) {
        const friendship = await friendshipWith(profileId);
        renderFriendAction(actions, profileId, friendship, user.id);
      }
      const friendsSection = $('friends-section');
      if (friendsSection) friendsSection.setAttribute('hidden', '');
    }

    renderFeedPostsForUser(profileId, $('profile-posts'));
  }

  function renderFriendAction(container, otherId, friendship, myId) {
    let html = '';
    if (!friendship) {
      html = `<button type="button" class="button primary" id="add-friend-btn">Add Friend</button>`;
    } else if (friendship.status === 'accepted') {
      html = `<button type="button" class="button secondary" id="remove-friend-btn">Friends · Remove</button>`;
    } else if (friendship.status === 'pending' && friendship.requester_id === myId) {
      html = `<button type="button" class="button ghost" disabled>Request sent</button><button type="button" class="button ghost" id="cancel-friend-btn">Cancel</button>`;
    } else if (friendship.status === 'pending' && friendship.addressee_id === myId) {
      html = `<button type="button" class="button primary" id="accept-friend-btn">Accept request</button>`;
    } else {
      html = `<button type="button" class="button primary" id="add-friend-btn">Add Friend</button>`;
    }
    container.innerHTML = html;
    $('add-friend-btn')?.addEventListener('click', async () => { try { await sendFriendRequest(otherId); location.reload(); } catch (e) { window.showToast?.(e.message || 'Could not send.', 'error'); } });
    $('cancel-friend-btn')?.addEventListener('click', async () => { await cancelFriendRequest(friendship.id); location.reload(); });
    $('accept-friend-btn')?.addEventListener('click', async () => { await respondFriendRequest(friendship.id, true); location.reload(); });
    $('remove-friend-btn')?.addEventListener('click', async () => { await unfriend(friendship.id); location.reload(); });
  }

  async function renderFeedPostsForUser(userId, container) {
    if (!container) return;
    const u = await currentUser();
    const posts = await listUserPosts(userId);
    container.innerHTML = posts.map((p) => renderPost(p, u?.id)).join('') || '<p class="muted">No posts yet.</p>';
    wirePostEvents(container, () => renderFeedPostsForUser(userId, container));
  }

  document.addEventListener('DOMContentLoaded', () => {
    if ($('feed-list')) initFeedPage();
    if ($('profile-main')) initProfilePage();
    if ($('moderation-queue')) renderAdminReports($('moderation-queue'));
  });

  window.cbtSocial = {
    currentUser, uploadImage, uploadAvatar, removeAvatar, updateMyProfile,
    profileById, searchUsers, listSuggestedUsers, friendshipWith,
    sendFriendRequest, respondFriendRequest, cancelFriendRequest, unfriend,
    listFriends, listIncomingRequests, listOutgoingRequests,
    createPost, deletePost, listFeed, listUserPosts, toggleLike, listComments, addComment, deleteComment,
    reportContent, reportPost, listReports, setReportStatus, renderAdminReports,
    renderFeed, renderFriends, renderRequests, avatarHtml,
  };
})();
