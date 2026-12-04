let adminUser = null;
let courseCache = [];
let examCache = [];
let userCache = [];

const byId = (id) => document.getElementById(id);

function formatDate(value) {
  return value ? new Date(value).toLocaleString() : '-';
}

async function hashQuestionText(text) {
  const normalized = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function loadingRows(columns, rows = 3) {
  return Array.from({ length: rows }, () => `<tr><td colspan="${columns}"><div class="skeleton skeleton-line wide"></div><div class="skeleton skeleton-line short"></div></td></tr>`).join('');
}

function emptyRow(columns, title, note = '') {
  return `<tr><td colspan="${columns}"><div class="empty-state"><h3>${escapeHtml(title)}</h3>${note ? `<p>${escapeHtml(note)}</p>` : ''}</div></td></tr>`;
}

function badgeFor(status) {
  if (['published', 'active', 'submitted', 'graded'].includes(status)) return 'badge-pass';
  if (['closed', 'inactive'].includes(status)) return 'badge-fail';
  return 'badge-student';
}

async function logAction(action, details = '') {
  try {
    await window.supabase.from('audit_logs').insert([{
      user_id: adminUser.id,
      action,
      details,
    }]);
  } catch (error) {
    console.warn('Activity log could not be written', error);
  }
}

async function loadStats() {
  const [users, courses, questions, exams, sessions] = await Promise.all([
    window.supabase.from('profiles').select('id', { count: 'exact', head: true }),
    window.supabase.from('courses').select('id', { count: 'exact', head: true }),
    window.supabase.from('questions').select('id', { count: 'exact', head: true }),
    window.supabase.from('exams').select('id', { count: 'exact', head: true }),
    window.supabase.from('exam_sessions').select('id', { count: 'exact', head: true }),
  ]);
  byId('stat-users').textContent = users.count ?? 0;
  byId('stat-courses').textContent = courses.count ?? 0;
  byId('stat-questions').textContent = questions.count ?? 0;
  byId('stat-exams').textContent = exams.count ?? 0;
  byId('stat-sessions').textContent = sessions.count ?? 0;
}

function fillCourseSelect(element) {
  const previous = element.value;
  element.innerHTML = '<option value="">Select a course</option>' + courseCache
    .map((course) => `<option value="${course.id}">${escapeHtml(course.code)} - ${escapeHtml(course.name)}</option>`)
    .join('');
  if (previous) element.value = previous;
}

async function loadLookups() {
  const { data, error } = await window.supabase.from('courses').select('id, code, name').order('code');
  if (error) throw error;
  courseCache = data || [];
  fillCourseSelect(byId('question-course'));
  fillCourseSelect(byId('exam-course'));
  fillCourseSelect(byId('ai-course'));
}

function questionCount(course) {
  return Number(course.questions?.[0]?.count ?? course.questions?.count ?? 0);
}

async function loadCourses() {
  const tbody = byId('course-table-body');
  tbody.innerHTML = loadingRows(5);
  try {
    const { data, error } = await window.supabase
      .from('courses')
      .select('*, departments(name), questions(count)')
      .order('created_at', { ascending: false });
    if (error) throw error;
    courseCache = data || [];
    tbody.innerHTML = courseCache.map((course) => `
      <tr>
        <td data-label="Code"><strong>${escapeHtml(course.code)}</strong></td>
        <td data-label="Name">${escapeHtml(course.name)}</td>
        <td data-label="Topic">${escapeHtml(course.topic || '-')}</td>
        <td data-label="Questions">${questionCount(course)}</td>
        <td data-label="Actions"><div class="btn-group">
          <button class="button secondary btn-sm" onclick="openQuestions('${course.id}')">Questions</button>
          <button class="button danger btn-sm" onclick="deleteCourse('${course.id}')">Delete</button>
        </div></td>
      </tr>`).join('') || emptyRow(5, 'No courses yet.', 'Create a course to start building your question bank.');
    fillCourseSelect(byId('question-course'));
    fillCourseSelect(byId('exam-course'));
    fillCourseSelect(byId('ai-course'));
  } catch (error) {
    console.error('Course load error', error);
    tbody.innerHTML = emptyRow(5, 'Unable to load courses.', 'Confirm the database schema has been applied.');
  }
}

async function loadExams() {
  const tbody = byId('exam-table-body');
  tbody.innerHTML = loadingRows(6);
  try {
    const { data, error } = await window.supabase
      .from('exams')
      .select('*, courses(code, name)')
      .order('created_at', { ascending: false });
    if (error) throw error;
    examCache = data || [];
    tbody.innerHTML = examCache.map((exam) => `
      <tr>
        <td data-label="Exam"><strong>${escapeHtml(exam.title)}</strong></td>
        <td data-label="Course">${escapeHtml(exam.courses?.code || '-')} ${escapeHtml(exam.courses?.name || '')}</td>
        <td data-label="Questions">${exam.total_questions}</td>
        <td data-label="Duration">${exam.duration_minutes} min</td>
        <td data-label="Status"><span class="badge ${badgeFor(exam.status)}">${escapeHtml(exam.status)}</span></td>
        <td data-label="Actions"><div class="btn-group">
          ${exam.status !== 'published' ? `<button class="button secondary btn-sm" onclick="setExamStatus('${exam.id}', 'published')">Publish</button>` : ''}
          ${exam.status !== 'closed' ? `<button class="button ghost btn-sm" onclick="setExamStatus('${exam.id}', 'closed')">Close</button>` : ''}
          <button class="button danger btn-sm" onclick="deleteExam('${exam.id}')">Delete</button>
        </div></td>
      </tr>`).join('') || emptyRow(6, 'No exams yet.', 'Create an exam and publish it when it is ready.');
  } catch (error) {
    console.error('Exam load error', error);
    tbody.innerHTML = emptyRow(6, 'Unable to load exams.', 'Confirm the database schema has been applied.');
  }
}

async function loadUsers() {
  const tbody = byId('user-table-body');
  tbody.innerHTML = loadingRows(6);
  try {
    const { data, error } = await window.supabase.from('profiles').select('*').order('created_at', { ascending: false });
    if (error) throw error;
    userCache = data || [];
    tbody.innerHTML = userCache.map((profile) => {
      const self = profile.id === adminUser.id;
      const roleCell = self
        ? '<span class="badge badge-admin">Administrator (you)</span>'
        : `<select id="user-role-${profile.id}" aria-label="Role for ${escapeHtml(profile.email || 'user')}"><option value="student" ${profile.role === 'student' ? 'selected' : ''}>Student</option><option value="admin" ${profile.role === 'admin' ? 'selected' : ''}>Administrator</option></select>`;
      const statusCell = self
        ? '<span class="badge badge-pass">active</span>'
        : `<select id="user-status-${profile.id}" aria-label="Status for ${escapeHtml(profile.email || 'user')}"><option value="active" ${profile.status !== 'inactive' ? 'selected' : ''}>Active</option><option value="inactive" ${profile.status === 'inactive' ? 'selected' : ''}>Inactive</option></select>`;
      return `<tr>
        <td data-label="Name">${escapeHtml(profile.full_name || '-')}</td>
        <td data-label="Email">${escapeHtml(profile.email || '-')}</td>
        <td data-label="Role">${roleCell}</td>
        <td data-label="Status">${statusCell}</td>
        <td data-label="Joined">${formatDate(profile.created_at)}</td>
        <td data-label="Actions"><div class="btn-group">
          <button class="button ghost btn-sm" onclick="sendPasswordReset('${profile.id}')">Reset Password</button>
          ${self ? '' : `<button class="button primary btn-sm" onclick="saveUser('${profile.id}')">Save</button>`}
        </div></td>
      </tr>`;
    }).join('') || emptyRow(6, 'No users found.');
  } catch (error) {
    console.error('User load error', error);
    tbody.innerHTML = emptyRow(6, 'Unable to load users.', 'Confirm the database schema has been applied.');
  }
}

async function loadSessions() {
  const tbody = byId('session-table-body');
  tbody.innerHTML = loadingRows(6);
  try {
    const { data, error } = await window.supabase
      .from('exam_sessions')
      .select('*, exams(title), courses(code, name), profiles(full_name, email)')
      .order('start_time', { ascending: false });
    if (error) throw error;
    tbody.innerHTML = (data || []).map((session) => `
      <tr>
        <td data-label="Student">${escapeHtml(session.profiles?.full_name || session.profiles?.email || 'Student')}</td>
        <td data-label="Exam">${escapeHtml(session.exams?.title || session.courses?.name || 'Exam')}</td>
        <td data-label="Status"><span class="badge ${badgeFor(session.status)}">${escapeHtml(session.status)}</span></td>
        <td data-label="Score">${session.score}</td>
        <td data-label="Started">${formatDate(session.start_time)}</td>
        <td data-label="Actions">${session.status === 'in_progress'
          ? `<button class="button danger btn-sm" onclick="closeSession('${session.id}')">End Session</button>`
          : '<a class="button ghost btn-sm" href="results.html">View Results</a>'}</td>
      </tr>`).join('') || emptyRow(6, 'No exam sessions yet.', 'Sessions appear when students start an exam.');
  } catch (error) {
    console.error('Session load error', error);
    tbody.innerHTML = emptyRow(6, 'Unable to load sessions.', 'Confirm the database schema has been applied.');
  }
}

async function loadSettings() {
  try {
    const { data, error } = await window.supabase.from('system_settings').select('*');
    if (error) throw error;
    const settings = Object.fromEntries((data || []).map((row) => [row.key, row.value]));
    byId('setting-site-name').value = settings.site_name || 'PRESIDO-CBT';
    byId('setting-pass').value = settings.default_pass_mark || '50';
    byId('setting-duration').value = settings.default_exam_duration || '30';
  } catch (error) {
    console.warn('Settings load error', error);
  }
}

async function loadLogs() {
  const tbody = byId('log-table-body');
  tbody.innerHTML = loadingRows(4);
  try {
    const { data, error } = await window.supabase
      .from('audit_logs')
      .select('*, profiles(full_name, email)')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    tbody.innerHTML = (data || []).map((log) => `
      <tr>
        <td data-label="Time">${formatDate(log.created_at)}</td>
        <td data-label="Actor">${escapeHtml(log.profiles?.full_name || log.profiles?.email || 'System')}</td>
        <td data-label="Action">${escapeHtml(log.action)}</td>
        <td data-label="Details">${escapeHtml(log.details || '-')}</td>
      </tr>`).join('') || emptyRow(4, 'No activity recorded yet.');
  } catch (error) {
    console.error('Log load error', error);
    tbody.innerHTML = emptyRow(4, 'Unable to load activity logs.', 'Confirm the database schema has been applied.');
  }
}

window.openQuestions = async (courseId) => {
  const course = courseCache.find((item) => item.id === courseId);
  const body = byId('admin-modal-body');
  byId('admin-modal-title').textContent = `Questions - ${course?.code || ''} ${course?.name || ''}`;
  body.innerHTML = '<div class="skeleton skeleton-line wide"></div><div class="skeleton skeleton-line"></div><div class="skeleton skeleton-line short"></div>';
  byId('admin-modal').style.display = 'flex';
  try {
    const { data, error } = await window.supabase.from('questions').select('*').eq('course_id', courseId).order('created_at');
    if (error) throw error;
    body.innerHTML = (data || []).map((question, index) => `
      <div class="question-review">
        <div class="question-review-head">
          <strong>${index + 1}. ${escapeHtml(question.question_text)}</strong>
          <button class="button danger btn-sm" onclick="deleteQuestion('${question.id}', '${courseId}')">Delete</button>
        </div>
        <div class="small">A. ${escapeHtml(question.option_a)} | B. ${escapeHtml(question.option_b)} | C. ${escapeHtml(question.option_c)} | D. ${escapeHtml(question.option_d)}</div>
        <div class="small success-text">Correct: ${question.correct_answer} | Difficulty: ${escapeHtml(question.difficulty)}</div>
      </div>`).join('') || '<div class="empty-state"><h3>No questions for this course.</h3></div>';
  } catch (error) {
    console.error('Question load error', error);
    body.innerHTML = '<div class="empty-state"><h3>Unable to load questions.</h3></div>';
    window.showToast('Questions could not be loaded.', 'error');
  }
};

window.deleteQuestion = async (questionId, courseId) => {
  const confirmed = await window.confirmDialog({
    title: 'Delete question?',
    message: 'This question will be removed permanently.',
    confirmText: 'Delete Question',
  });
  if (!confirmed) return;
  const { error } = await window.supabase.from('questions').delete().eq('id', questionId);
  if (error) return window.showToast(error.message, 'error');
  await logAction('DELETE_QUESTION', `Deleted question ${questionId}`);
  await window.openQuestions(courseId);
  await loadCourses();
  await loadStats();
  window.showToast('Question deleted.');
};

window.deleteCourse = async (courseId) => {
  const confirmed = await window.confirmDialog({
    title: 'Delete course?',
    message: 'This course and all its questions and exams will be removed permanently.',
    confirmText: 'Delete Course',
  });
  if (!confirmed) return;
  const { error } = await window.supabase.from('courses').delete().eq('id', courseId);
  if (error) return window.showToast(error.message, 'error');
  await logAction('DELETE_COURSE', `Deleted course ${courseId}`);
  await loadCourses();
  await loadExams();
  await loadStats();
  window.showToast('Course deleted.');
};

window.setExamStatus = async (examId, status) => {
  const { error } = await window.supabase.from('exams').update({ status }).eq('id', examId);
  if (error) return window.showToast(error.message, 'error');
  await logAction('UPDATE_EXAM_STATUS', `Exam ${examId} set to ${status}`);
  await loadExams();
  window.showToast(`Exam marked ${status}.`);
};

window.deleteExam = async (examId) => {
  const confirmed = await window.confirmDialog({
    title: 'Delete exam?',
    message: 'This exam and its sessions will be removed permanently.',
    confirmText: 'Delete Exam',
  });
  if (!confirmed) return;
  const { error } = await window.supabase.from('exams').delete().eq('id', examId);
  if (error) return window.showToast(error.message, 'error');
  await logAction('DELETE_EXAM', `Deleted exam ${examId}`);
  await loadExams();
  await loadStats();
  window.showToast('Exam deleted.');
};

window.saveUser = async (userId) => {
  if (userId === adminUser.id) return window.showToast('You cannot change your own role or status here.', 'warning');
  const role = byId(`user-role-${userId}`).value;
  const status = byId(`user-status-${userId}`).value;
  const { error } = await window.supabase.from('profiles').update({ role, status }).eq('id', userId);
  if (error) return window.showToast(error.message, 'error');
  await logAction('UPDATE_USER', `User ${userId}: role=${role}, status=${status}`);
  await loadUsers();
  window.showToast('User updated.');
};

window.sendPasswordReset = async (userId) => {
  const profile = userCache.find((item) => item.id === userId);
  if (!profile?.email) return window.showToast('This account has no email address.', 'error');
  const confirmed = await window.confirmDialog({
    title: 'Send password reset email?',
    message: `A secure reset link will be emailed to ${profile.email}. Passwords are hashed and cannot be viewed.`,
    confirmText: 'Send Email',
  });
  if (!confirmed) return;
  const redirectTo = new URL('reset-password.html', window.location.href).href;
  const { error } = await window.supabase.auth.resetPasswordForEmail(profile.email, { redirectTo });
  if (error) return window.showToast(error.message, 'error');
  await logAction('PASSWORD_RESET_EMAIL', `Sent password reset email to ${profile.email}`);
  window.showToast(`Reset email sent to ${profile.email}.`);
};

window.closeSession = async (sessionId) => {
  const confirmed = await window.confirmDialog({
    title: 'End session now?',
    message: 'The session will use the score currently stored for this attempt.',
    confirmText: 'End Session',
  });
  if (!confirmed) return;
  const { error } = await window.supabase.from('exam_sessions').update({
    status: 'submitted',
    end_time: new Date().toISOString(),
    submitted_at: new Date().toISOString(),
  }).eq('id', sessionId);
  if (error) return window.showToast(error.message, 'error');
  await logAction('CLOSE_SESSION', `Closed session ${sessionId}`);
  await loadSessions();
  await loadStats();
  window.showToast('Session ended.');
};

window.closeModal = () => { byId('admin-modal').style.display = 'none'; };

function setupTabs() {
  document.querySelectorAll('.admin-tab').forEach((tab) => tab.setAttribute('aria-selected', String(tab.classList.contains('active'))));
  document.querySelectorAll('.admin-tab').forEach((tab) => {
    tab.addEventListener('click', async () => {
      document.querySelectorAll('.admin-tab').forEach((item) => {
        item.classList.remove('active');
        item.setAttribute('aria-selected', 'false');
      });
      document.querySelectorAll('.admin-panel').forEach((item) => item.classList.remove('active'));
      tab.classList.add('active');
      tab.setAttribute('aria-selected', 'true');
      document.querySelector(`#panel-${tab.dataset.panel}`).classList.add('active');
      if (tab.dataset.panel === 'users') await loadUsers();
      if (tab.dataset.panel === 'sessions') await loadSessions();
      if (tab.dataset.panel === 'settings') await loadSettings();
      if (tab.dataset.panel === 'logs') await loadLogs();
    });
  });
}

function setupForms() {
  byId('course-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.target.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const topic = byId('course-topic').value.trim();
      const { data: course, error } = await window.supabase.from('courses').insert([{
        code: byId('course-code').value.trim(),
        name: byId('course-name').value.trim(),
        topic,
        description: `Course covering ${topic}`,
        created_by: adminUser.id,
      }]).select().single();
      if (error) throw error;

      await logAction('CREATE_COURSE', `${course.code} - ${course.name}`);
      window.showToast('Course created. Generate questions with AI when ready.');
      event.target.reset();
      await loadLookups();
      await loadCourses();
      await loadStats();
      window.cbtAi?.prefill(course.id, topic);
      window.showToast('Course created. Generate draft questions when ready.');
    } catch (error) {
      window.showToast(error.message || 'Could not create course.', 'error');
    } finally {
      button.disabled = false;
    }
  });

  byId('question-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.target.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const { data, error } = await window.supabase.from('questions').insert([{
        course_id: byId('question-course').value,
        question_text: byId('question-text').value.trim(),
        option_a: byId('option-a').value.trim(),
        option_b: byId('option-b').value.trim(),
        option_c: byId('option-c').value.trim(),
        option_d: byId('option-d').value.trim(),
        correct_answer: byId('correct-answer').value,
        difficulty: byId('difficulty').value,
        source: 'manual',
        question_hash: await hashQuestionText(byId('question-text').value),
      }]).select().single();
      if (error) throw error;
      await logAction('CREATE_QUESTION', `Question added to course ${data.course_id}`);
      window.showToast('Question added.');
      event.target.reset();
      await loadCourses();
      await loadStats();
    } catch (error) {
      window.showToast(error.message || 'Could not add question.', 'error');
    } finally {
      button.disabled = false;
    }
  });

  byId('exam-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.target.querySelector('button[type="submit"]');
    const start = byId('exam-start').value;
    const end = byId('exam-end').value;
    if (start && end && new Date(end) <= new Date(start)) return window.showToast('The end time must be after the start time.', 'warning');
    button.disabled = true;
    try {
      const { data, error } = await window.supabase.from('exams').insert([{
        course_id: byId('exam-course').value,
        title: byId('exam-title-input').value.trim(),
        total_questions: parseInt(byId('exam-total').value, 10),
        duration_minutes: parseInt(byId('exam-duration').value, 10),
        pass_mark: parseInt(byId('exam-pass').value, 10),
        start_time: start ? new Date(start).toISOString() : null,
        end_time: end ? new Date(end).toISOString() : null,
        status: byId('exam-status').value,
        created_by: adminUser.id,
      }]).select().single();
      if (error) throw error;
      await logAction('CREATE_EXAM', `${data.title} (${data.status})`);
      window.showToast('Exam created.');
      event.target.reset();
      byId('exam-total').value = 10;
      byId('exam-duration').value = 30;
      byId('exam-pass').value = 50;
      await loadExams();
      await loadStats();
    } catch (error) {
      window.showToast(error.message || 'Could not create exam.', 'error');
    } finally {
      button.disabled = false;
    }
  });

  byId('settings-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.target.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const rows = [
        { key: 'site_name', value: byId('setting-site-name').value.trim() },
        { key: 'default_pass_mark', value: byId('setting-pass').value },
        { key: 'default_exam_duration', value: byId('setting-duration').value },
      ];
      const { error } = await window.supabase.from('system_settings').upsert(rows, { onConflict: 'key' });
      if (error) throw error;
      await logAction('UPDATE_SETTINGS', 'Updated system settings');
      window.showToast('Settings saved.');
    } catch (error) {
      window.showToast(error.message || 'Could not save settings.', 'error');
    } finally {
      button.disabled = false;
    }
  });
}

(async () => {
  adminUser = await window.cbtAuth.initAuth();
  if (!adminUser) { location.href = window.cbtAuth.loginPath(); return; }
  if (adminUser.role !== 'admin') { location.href = 'student.html'; return; }

  byId('admin-welcome').textContent = `${adminUser.full_name || adminUser.email} | Administrator`;
  window.cbtAdminUser = adminUser;
  setupTabs();
  setupForms();
  window.cbtAi?.setup();
  document.addEventListener('cbt:questions-changed', async () => {
    await Promise.all([loadCourses(), loadStats()]);
  });
  byId('admin-modal').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) window.closeModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') window.closeModal();
  });

  try {
    await loadLookups();
    await Promise.all([loadCourses(), loadExams(), loadStats(), loadSettings()]);
  } catch (error) {
    console.error('Dashboard init error', error);
    window.showToast('Dashboard could not load. Confirm the database schema and admin policies are installed.', 'error', 7000);
  }
})();
