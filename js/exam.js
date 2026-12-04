const params = new URLSearchParams(window.location.search);
const examId = params.get('exam');
const courseIdParam = params.get('id');

const loading = document.getElementById('exam-loading');
const wrapper = document.getElementById('exam-wrapper');
const done = document.getElementById('exam-done');
const examTitle = document.getElementById('exam-title');
const examCourse = document.getElementById('exam-course');
const timerEl = document.getElementById('timer');
const questionsContainer = document.getElementById('questions-container');
const submitBtn = document.getElementById('submit-btn');
const qCounter = document.getElementById('q-counter');
const progressBar = document.getElementById('progress-bar');

let user = null;
let course = null;
let exam = null;
let questions = [];
let currentIndex = 0;
let answers = {};
let timeLeft = 0;
let timerInterval = null;
let sessionId = null;
let submitted = false;

async function init() {
  try {
    user = await window.cbtAuth.initAuth();
    if (!user) { location.href = window.cbtAuth.loginPath(); return; }

    let courseId;
    if (examId) {
      const { data, error } = await window.supabase
        .from('exams')
        .select('*, courses(*, departments(name))')
        .eq('id', examId)
        .single();
      if (error) throw error;
      exam = data;
      course = data.courses;
      courseId = data.course_id;
    } else if (courseIdParam) {
      const { data, error } = await window.supabase
        .from('courses')
        .select('*, departments(name)')
        .eq('id', courseIdParam)
        .single();
      if (error) throw error;
      course = data;
      courseId = data.id;
    } else {
      throw new Error('No exam was selected.');
    }

    if (!course) throw new Error('The exam course could not be found.');
    examTitle.textContent = exam?.title || `${course.code} - ${course.name}`;
    examCourse.textContent = `${course.code || ''} ${course.name || ''}${course.departments ? ` | ${course.departments.name}` : ''}`;

    let questionQuery = window.supabase
      .from('questions')
      .select('*')
      .eq('course_id', courseId)
      .order('created_at');
    if (exam?.total_questions) questionQuery = questionQuery.limit(exam.total_questions);

    const { data: questionData, error: questionError } = await questionQuery;
    if (questionError) throw questionError;
    questions = questionData || [];
    if (!questions.length) throw new Error('No questions are available for this exam.');

    timeLeft = exam?.duration_minutes
      ? Number(exam.duration_minutes) * 60
      : Math.max(15, Math.ceil(questions.length / 2)) * 60;

    let existingQuery = window.supabase
      .from('exam_sessions')
      .select('*')
      .eq('student_id', user.id)
      .eq('status', 'in_progress');
    existingQuery = examId ? existingQuery.eq('exam_id', examId) : existingQuery.eq('course_id', courseId);
    const { data: existingRows, error: existingError } = await existingQuery
      .order('start_time', { ascending: false })
      .limit(1);
    if (existingError) throw existingError;

    const existing = existingRows?.[0];
    if (existing) {
      sessionId = existing.id;
      const elapsed = Math.floor((Date.now() - new Date(existing.start_time).getTime()) / 1000);
      timeLeft = Math.max(0, timeLeft - Math.max(0, elapsed));
      const { data: answerData } = await window.supabase.from('answers').select('*').eq('exam_session_id', sessionId);
      (answerData || []).forEach((answer) => { answers[answer.question_id] = answer.selected_answer; });
    } else {
      const payload = { course_id: courseId, student_id: user.id, status: 'in_progress' };
      if (examId) payload.exam_id = examId;
      const { data: session, error: sessionError } = await window.supabase
        .from('exam_sessions')
        .insert([payload])
        .select()
        .single();
      if (sessionError) throw sessionError;
      sessionId = session.id;
    }

    if (loading) loading.style.display = 'none';
    wrapper.style.display = 'block';
    renderQuestion();
    if (timeLeft <= 0) {
      await submitExam(true);
    } else {
      startTimer();
    }
  } catch (error) {
    console.error('Exam init error', error);
    if (loading) loading.textContent = `Unable to start the exam: ${error.message || 'check the console.'}`;
    window.showToast?.('The exam could not be started.', 'error');
  }
}

function updateTimerDisplay() {
  const seconds = Math.max(0, timeLeft);
  const minutes = Math.floor(seconds / 60).toString().padStart(2, '0');
  const remainder = (seconds % 60).toString().padStart(2, '0');
  timerEl.textContent = `${minutes}:${remainder}`;
  timerEl.classList.toggle('warning', seconds <= 600 && seconds > 300);
  timerEl.classList.toggle('danger', seconds <= 300);
}

function startTimer() {
  updateTimerDisplay();
  timerInterval = setInterval(() => {
    timeLeft -= 1;
    updateTimerDisplay();
    if (timeLeft <= 0) {
      clearInterval(timerInterval);
      submitExam(true);
    }
  }, 1000);
}

function renderQuestion() {
  const question = questions[currentIndex];
  const selected = answers[question.id] || '';
  progressBar.style.width = `${((currentIndex + 1) / questions.length) * 100}%`;
  qCounter.textContent = `Question ${currentIndex + 1} of ${questions.length}`;

  const esc = window.escapeHtml || ((value) => String(value ?? ''));
  const option = (letter, text) => `
    <label class="option-label ${selected === letter ? 'selected' : ''}">
      <input type="radio" name="answer" value="${letter}" ${selected === letter ? 'checked' : ''} onchange="window.selectAnswer('${question.id}', '${letter}')">
      <span class="option-text">${letter}. ${esc(text)}</span>
    </label>`;

  questionsContainer.innerHTML = `
    <div class="question-card">
      <div class="question-text">${currentIndex + 1}. ${esc(question.question_text)}</div>
      <div class="options">
        ${option('A', question.option_a)}
        ${option('B', question.option_b)}
        ${option('C', question.option_c)}
        ${option('D', question.option_d)}
      </div>
    </div>`;

  submitBtn.style.display = currentIndex === questions.length - 1 ? 'inline-block' : 'none';
}

window.selectAnswer = async (questionId, value) => {
  answers[questionId] = value;
  renderQuestion();
  try {
    const { error } = await window.supabase.from('answers').upsert([{
      exam_session_id: sessionId,
      question_id: questionId,
      selected_answer: value,
    }], { onConflict: 'exam_session_id,question_id' });
    if (error) throw error;
  } catch (error) {
    console.error('Answer save error', error);
    window.showToast?.('Your answer could not be saved. Check your connection.', 'error');
  }
};

async function submitExam(auto = false) {
  if (submitted) return;
  if (!auto && !confirm('Are you sure you want to submit this exam?')) return;
  submitted = true;
  clearInterval(timerInterval);
  submitBtn.disabled = true;

  const score = questions.reduce((total, question) => total + (answers[question.id] === question.correct_answer ? 1 : 0), 0);
  const total = questions.length;

  try {
    const { error } = await window.supabase.from('exam_sessions').update({
      end_time: new Date().toISOString(),
      score,
      total_questions: total,
      status: 'submitted',
      submitted_at: new Date().toISOString(),
    }).eq('id', sessionId);
    if (error) throw error;
  } catch (error) {
    console.error('Submit error', error);
    window.showToast?.('Your score could not be saved. Please contact an administrator.', 'error', 7000);
  }

  wrapper.style.display = 'none';
  done.style.display = 'block';
}

submitBtn.addEventListener('click', () => submitExam(false));

window.addEventListener('beforeunload', (event) => {
  if (wrapper.style.display !== 'none' && !submitted) {
    event.preventDefault();
    event.returnValue = '';
  }
});

init();
