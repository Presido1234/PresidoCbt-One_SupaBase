(function () {
  'use strict';

  const AI_MODEL = 'gpt-6-luna';
  const MAX_FILE_BYTES = 50 * 1024 * 1024;
  const MAX_SOURCE_CHARS = 500000;
  const AI_SOURCE_CHARS = 12000;
  const MAX_PDF_PAGES = 50;

  const byId = (id) => document.getElementById(id);
  const escape = (value) => window.escapeHtml ? window.escapeHtml(value) : String(value ?? '');
  const nowIso = () => new Date().toISOString();

  let reviewCache = [];
  let generating = false;
  let setupDone = false;

  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
  }

  function setStatus(message, state = 'idle') {
    const status = byId('ai-generator-status');
    if (!status) return;
    status.textContent = message;
    status.dataset.state = state;
  }

  function adminUser() {
    return window.cbtAdminUser;
  }

  async function logAiAction(action, details) {
    const user = adminUser();
    if (!user) return;
    try {
      await window.supabase.from('audit_logs').insert([{
        user_id: user.id,
        action,
        details,
      }]);
    } catch (error) {
      console.warn('AI activity could not be logged', error);
    }
  }

  async function hashText(text) {
    const normalized = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function currentMethod() {
    return byId('ai-method')?.value || 'topic';
  }

  function updateMethodFields() {
    const method = currentMethod();
    byId('ai-topic-group').hidden = method !== 'topic';
    byId('ai-paste-group').hidden = method !== 'paste';
    byId('ai-document-group').hidden = method !== 'document';
    const preview = byId('ai-extracted-preview-group');
    const textarea = byId('ai-extracted-text');
    if (preview && textarea) {
      preview.hidden = method !== 'document' || !textarea.value.trim();
    }
    byId('ai-topic').required = method === 'topic';
    byId('ai-source-text').required = method === 'paste';
    byId('ai-source-file').required = method === 'document';
  }

  function prefill(courseId, topic) {
    const courseSelect = byId('ai-course');
    if (courseSelect) courseSelect.value = courseId;
    const topicInput = byId('ai-topic');
    if (topicInput && !topicInput.value.trim()) topicInput.value = topic || '';
    setStatus('Course ready. Choose a method and generate drafts.');
  }

  function setGenerating(value) {
    generating = value;
    const button = byId('ai-generate-button');
    if (!button) return;
    button.disabled = value;
    button.textContent = value ? 'Generating draft questions...' : 'Generate Draft Questions';
  }

  const TEXT_EXTENSIONS = [
    '.txt', '.md', '.markdown', '.csv', '.tsv', '.html', '.htm',
    '.xml', '.json', '.jsonl', '.log', '.srt', '.vtt', '.rtf',
  ];

  function xmlUnescape(text) {
    return String(text || '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
      .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
  }

  function stripHtml(text) {
    return xmlUnescape(
      String(text || '')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    );
  }

  function stripRtf(text) {
    return String(text || '')
      .replace(/\{\*[\s\S]*?\}/g, ' ')
      .replace(/\\'[0-9a-fA-F]{2}/g, ' ')
      .replace(/\\[a-zA-Z]+\d* ?/g, ' ')
      .replace(/[{}]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  async function extractPptxText(file) {
    if (!window.JSZip) throw new Error('The PPTX reader could not be loaded. Check your internet connection.');
    const zip = await window.JSZip.loadAsync(await file.arrayBuffer());
    const slideNames = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name) || /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(name))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const slides = [];
    for (const name of slideNames) {
      const xml = await zip.files[name].async('text');
      const matches = [...xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)];
      const text = matches.map((m) => xmlUnescape(m[1])).join(' ').replace(/\s+/g, ' ').trim();
      if (text) slides.push(text);
    }
    return slides.join('\n\n');
  }

  async function extractSingleFileText(file) {
    if (!file) throw new Error('Choose a document to upload.');
    if (file.size > MAX_FILE_BYTES) throw new Error('The document is larger than the 50 MB limit.');
    const name = file.name.toLowerCase();

    if (name.endsWith('.docx')) {
      if (!window.mammoth) throw new Error('The DOCX reader could not be loaded. Check your internet connection.');
      const { value } = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
      return value || '';
    }

    if (name.endsWith('.pdf')) {
      if (!window.pdfjsLib) throw new Error('The PDF reader could not be loaded. Check your internet connection.');
      const pdf = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
      const pageCount = Math.min(pdf.numPages, MAX_PDF_PAGES);
      const pages = [];
      for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        pages.push(content.items.map((item) => item.str).join(' '));
      }
      return pages.join('\n\n');
    }

    if (name.endsWith('.pptx')) {
      return await extractPptxText(file);
    }

    if (name.endsWith('.html') || name.endsWith('.htm')) {
      return stripHtml(await file.text());
    }

    if (name.endsWith('.rtf')) {
      return stripRtf(await file.text());
    }

    if (TEXT_EXTENSIONS.some((ext) => name.endsWith(ext)) || !name.includes('.') || name.endsWith('.txt')) {
      return await file.text();
    }

    try {
      const text = await file.text();
      if (text && text.trim().length >= 1) return text;
    } catch (_) {}
    throw new Error('Unsupported file type. Upload PDF, DOCX, PPTX, TXT, MD, CSV, HTML, XML, JSON, RTF, or similar text files.');
  }

  async function extractDocumentTexts(files) {
    const list = Array.from(files || []);
    if (!list.length) throw new Error('Choose at least one document to upload.');
    const parts = [];
    for (const file of list) {
      const text = await extractSingleFileText(file);
      if (text && text.trim()) parts.push(`===== FILE: ${file.name} =====\n\n${text.trim()}`);
    }
    return parts.join('\n\n');
  }

  async function extractDocumentText(file) {
    const files = file ? [file] : [];
    return extractDocumentTexts(files);
  }

  function buildPrompt({ course, topic, method, difficulty, count, sourceText }) {
    const methodLabel = method === 'topic' ? 'Topic-based generation' : 'Source-grounded generation';
    const materialBlock = method === 'topic'
      ? 'No source document is provided. Use accurate, standard academic knowledge for the course and topic.'
      : `SOURCE MATERIAL\n---\n${sourceText}\n---`;

    return [
      {
        role: 'system',
        content: [
          {
            type: 'text',
            text: [
              'You are an experienced university lecturer and assessment editor creating high-quality multiple-choice questions for a computer-based testing system.',
              '',
              'EDUCATIONAL STANDARDS:',
              '1. Each question must test clear course knowledge or comprehension, not trivia or trick questions.',
              '2. The question stem must be complete, unambiguous, and self-contained.',
              '3. All four options (A-D) must be grammatically parallel, plausible, and clearly different from one another.',
              '4. Exactly one option must be unambiguously correct; the other three must be clearly incorrect distractors.',
              '5. Do not use "all of the above", "none of the above", "both A and B", or similar patterns.',
              '6. Avoid negative phrasing like "which of the following is NOT..." unless absolutely necessary.',
              '7. Keep options concise and similar in length.',
              '8. Provide a 1-2 sentence explanation of why the correct answer is correct.',
              '9. Spread correct answers across A, B, C, and D as evenly as possible.',
              '10. Return ONLY valid JSON matching the schema — no markdown fences, no commentary.',
            ].join('\n'),
          },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: [
              `COURSE: ${course.code} - ${course.name}`,
              `TOPIC OR FOCUS: ${topic}`,
              `METHOD: ${methodLabel}`,
              `DIFFICULTY: ${difficulty}`,
              `NUMBER OF QUESTIONS: ${count}`,
              '',
              materialBlock,
              '',
              'Produce exactly the requested number of distinct questions. Return one JSON object only.',
            ].join('\n'),
          },
        ],
      },
    ];
  }

  function questionSchema(count) {
    return {
      type: 'object',
      additionalProperties: false,
      required: ['questions'],
      properties: {
        questions: {
          type: 'array',
          minItems: count,
          maxItems: count,
          items: {
            type: 'object',
            additionalProperties: false,
            required: [
              'question_text', 'option_a', 'option_b', 'option_c', 'option_d',
              'correct_option', 'explanation', 'difficulty', 'topic', 'source_excerpt',
            ],
            properties: {
              question_text: { type: 'string' },
              option_a: { type: 'string' },
              option_b: { type: 'string' },
              option_c: { type: 'string' },
              option_d: { type: 'string' },
              correct_option: { type: 'string', enum: ['A', 'B', 'C', 'D'] },
              explanation: { type: 'string' },
              difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
              topic: { type: 'string' },
              source_excerpt: { type: 'string' },
            },
          },
        },
      },
    };
  }

  function responseText(response) {
    const content = response?.message?.content ?? response?.text ?? response?.result ?? response;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map((part) => typeof part === 'string' ? part : part?.text || '').join('');
    }
    return JSON.stringify(content);
  }

  async function callPuter(messages, count) {
    if (!window.puter?.ai?.chat) {
      throw new Error('Puter.js did not load. Check your internet connection and reload the page.');
    }

    let raw;
    try {
      const response = await window.puter.ai.chat(messages, {
        model: AI_MODEL,
        temperature: 0.35,
        normalize: true,
        outputFormat: {
          type: 'json_schema',
          schema: questionSchema(count),
          name: 'cbt_questions',
          strict: true,
        },
      });
      raw = responseText(response);
    } catch (error) {
      if (!/output|schema|format|structured|unsupported/i.test(error?.message || '')) throw error;
      const response = await window.puter.ai.chat(messages, {
        model: AI_MODEL,
        temperature: 0.35,
        normalize: true,
      });
      raw = responseText(response);
    }
    return raw;
  }

  function parseQuestions(raw) {
    let text = String(raw || '').trim();
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) text = text.slice(firstBrace, lastBrace + 1);

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      console.error('Raw AI response (first 2000 chars):', String(raw || '').slice(0, 2000));
      throw new Error('The AI response was not valid JSON. Try again with a shorter or clearer source.');
    }

    const list = Array.isArray(parsed) ? parsed : parsed?.questions;
    if (!Array.isArray(list) || !list.length) {
      console.error('Raw AI response (first 2000 chars):', String(raw || '').slice(0, 2000));
      throw new Error('The AI did not return any questions. Try a more specific topic or source.');
    }
    return list;
  }

  function clean(value, maxLength = 2000) {
    return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
  }

  function normalizeQuestions(list, { count, difficulty, fallbackTopic, method }) {
    const accepted = [];
    const seen = new Set();

    list.slice(0, count * 2).forEach((item) => {
      const questionText = clean(item?.question_text, 1200);
      const optionA = clean(item?.option_a, 500);
      const optionB = clean(item?.option_b, 500);
      const optionC = clean(item?.option_c, 500);
      const optionD = clean(item?.option_d, 500);
      const correctOption = clean(item?.correct_option, 1).toUpperCase();
      const options = [optionA, optionB, optionC, optionD];

      if (questionText.length < 8) return;
      if (options.some((option) => !option || option.length < 3)) return;
      if (new Set(options.map((option) => option.toLowerCase())).size !== 4) return;
      if (!['A', 'B', 'C', 'D'].includes(correctOption)) return;

      const lower = questionText.toLowerCase();
      if (
        lower.includes('i cannot') ||
        lower.includes('as an ai') ||
        lower.includes('all of the above') ||
        lower.includes('none of the above') ||
        lower.includes('both a and b') ||
        lower.includes('here is') ||
        lower.includes('sure, here')
      ) {
        return;
      }

      const key = questionText.toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (seen.has(key)) return;
      seen.add(key);

      const itemDifficulty = clean(item?.difficulty, 10).toLowerCase();
      accepted.push({
        question_text: questionText,
        option_a: optionA,
        option_b: optionB,
        option_c: optionC,
        option_d: optionD,
        correct_option: correctOption,
        explanation: clean(item?.explanation, 1500),
        difficulty: ['easy', 'medium', 'hard'].includes(itemDifficulty) ? itemDifficulty : (difficulty === 'mixed' ? 'medium' : difficulty),
        topic: clean(item?.topic, 200) || fallbackTopic,
        source_excerpt: method === 'topic' ? '' : clean(item?.source_excerpt, 500),
      });
    });

    if (!accepted.length) {
      throw new Error('The AI returned questions that failed the quality checks. Try again with a clearer topic or source.');
    }
    return accepted.slice(0, count);
  }

  function balanceCorrectOptions(questions) {
    const cycle = ['A', 'C', 'B', 'D'];

    questions.forEach((question, index) => {
      const target = cycle[index % cycle.length];
      const current = question.correct_option;
      if (current === target) return;

      const options = {
        A: question.option_a,
        B: question.option_b,
        C: question.option_c,
        D: question.option_d,
      };
      [options[target], options[current]] = [options[current], options[target]];
      question.option_a = options.A;
      question.option_b = options.B;
      question.option_c = options.C;
      question.option_d = options.D;
      question.correct_option = target;
    });

    return questions;
  }

  async function createBatch({ courseId, method, sourceName, count, difficulty }) {
    const user = adminUser();
    const { data, error } = await window.supabase.from('ai_batches').insert([{
      course_id: courseId,
      created_by: user?.id,
      method,
      source_name: sourceName,
      requested_count: count,
      difficulty,
      model: AI_MODEL,
      status: 'processing',
    }]).select('id').single();
    if (error) throw error;
    return data.id;
  }

  async function failBatch(batchId, message) {
    if (!batchId) return;
    await window.supabase.from('ai_batches').update({
      status: 'failed',
      error_message: String(message || 'Question generation failed.').slice(0, 1000),
      completed_at: nowIso(),
    }).eq('id', batchId);
  }

  async function saveDrafts({ batchId, courseId, questions }) {
    const hashes = questions.map((question) => question.question_hash);
    const [draftCheck, bankCheck] = await Promise.all([
      window.supabase.from('ai_generated_questions')
        .select('question_hash')
        .in('question_hash', hashes)
        .neq('status', 'rejected'),
      window.supabase.from('questions')
        .select('question_hash')
        .in('question_hash', hashes)
        .not('question_hash', 'is', null),
    ]);
    if (draftCheck.error) throw draftCheck.error;
    if (bankCheck.error) throw bankCheck.error;

    const existing = new Set([
      ...(draftCheck.data || []).map((item) => item.question_hash),
      ...(bankCheck.data || []).map((item) => item.question_hash),
    ]);
    const fresh = questions.filter((question) => !existing.has(question.question_hash));

    if (!fresh.length) {
      throw new Error('All generated questions already exist in the question bank or review queue.');
    }

    const { error } = await window.supabase.from('ai_generated_questions').insert(
      fresh.map((question) => ({
        batch_id: batchId,
        course_id: courseId,
        question_text: question.question_text,
        option_a: question.option_a,
        option_b: question.option_b,
        option_c: question.option_c,
        option_d: question.option_d,
        correct_option: question.correct_option,
        explanation: question.explanation || null,
        difficulty: question.difficulty,
        topic: question.topic || null,
        source_excerpt: question.source_excerpt || null,
        question_hash: question.question_hash,
        status: 'pending',
      })),
    );
    if (error) throw error;

    return {
      saved: fresh.length,
      duplicates: questions.length - fresh.length,
    };
  }

  async function handleGenerate(event) {
    event.preventDefault();
    if (generating) return;

    const courseId = byId('ai-course').value;
    const method = currentMethod();
    const count = Math.max(5, Math.min(100, parseInt(byId('ai-count').value, 10) || 10));
    const difficulty = byId('ai-difficulty').value;
    let topic = byId('ai-topic').value.trim();
    let sourceText = '';
    let sourceName = null;
    let batchId = null;

    if (!courseId) {
      window.showToast('Select a course first.', 'warning');
      return;
    }

    setGenerating(true);

    try {
      setStatus('Preparing the course and source material...', 'loading');

      const { data: course, error: courseError } = await window.supabase
        .from('courses')
        .select('id, code, name, topic')
        .eq('id', courseId)
        .single();
      if (courseError) throw courseError;

      if (method === 'topic') {
        topic = topic || course.topic || '';
        if (!topic) throw new Error('Enter a topic or add a topic to the course first.');
      } else if (method === 'paste') {
        sourceText = byId('ai-source-text').value.trim();
        if (sourceText.length < 100) throw new Error('Paste at least 100 characters of source text.');
        sourceName = 'Pasted text';
        topic = topic || course.topic || 'Source-based questions';
      } else {
        const files = byId('ai-source-file').files || [];
        if (!files.length) throw new Error('Choose at least one PDF, DOCX, PPTX, TXT, or other supported document.');
        sourceText = byId('ai-extracted-text').value.trim();
        if (!sourceText) {
          setStatus(`Extracting text from ${files.length} file${files.length === 1 ? '' : 's'}...`, 'loading');
          sourceText = await extractDocumentTexts(files);
          byId('ai-extracted-text').value = sourceText;
          const previewGroup = byId('ai-extracted-preview-group');
          if (previewGroup) previewGroup.hidden = false;
          const countEl = byId('ai-extracted-count');
          if (countEl) countEl.textContent = `${sourceText.length.toLocaleString()} / ${MAX_SOURCE_CHARS.toLocaleString()} characters`;
        }
        sourceName = files.length === 1 ? files[0].name : `${files.length} files`;
        topic = topic || course.topic || 'Source-based questions';
      }

      if (sourceText.length < 100 && method !== 'topic') {
        throw new Error('The document does not contain enough readable text. Scanned PDFs are not supported.');
      }

      if (sourceText.length > MAX_SOURCE_CHARS) {
        sourceText = sourceText.slice(0, MAX_SOURCE_CHARS);
        byId('ai-extracted-text').value = sourceText;
        const countEl = byId('ai-extracted-count');
        if (countEl) countEl.textContent = `${sourceText.length.toLocaleString()} / ${MAX_SOURCE_CHARS.toLocaleString()} characters`;
        window.showToast(`Source text was trimmed to ${MAX_SOURCE_CHARS.toLocaleString()} characters.`, 'warning', 5000);
      }

      const aiSourceText = sourceText.slice(0, AI_SOURCE_CHARS);

      setStatus(`Creating a review batch for ${count} questions...`, 'loading');
      batchId = await createBatch({ courseId, method, sourceName, count, difficulty });

      setStatus('Contacting Puter AI. Sign in to Puter if prompted...', 'loading');
      const messages = buildPrompt({ course, topic, method, difficulty, count, sourceText: aiSourceText });
      let raw = await callPuter(messages, count);
      let normalized;
      try {
        setStatus('Checking the response and removing duplicates...', 'loading');
        normalized = normalizeQuestions(parseQuestions(raw), {
          count,
          difficulty,
          fallbackTopic: topic,
          method,
        });
      } catch (parseError) {
        setStatus('Retrying with stricter JSON instruction...', 'loading');
        const strictMessages = [
          ...messages,
          {
            role: 'user',
            content: [{ type: 'text', text: 'Return ONLY valid JSON. No markdown fences, no introductory text, no explanation outside the JSON object.' }],
          },
        ];
        raw = await callPuter(strictMessages, count);
        normalized = normalizeQuestions(parseQuestions(raw), {
          count,
          difficulty,
          fallbackTopic: topic,
          method,
        });
      }
      balanceCorrectOptions(normalized);
      for (const question of normalized) {
        question.question_hash = await hashText(question.question_text);
      }

      const result = await saveDrafts({ batchId, courseId, questions: normalized });
      await window.supabase.from('ai_batches').update({
        status: 'ready',
        completed_at: nowIso(),
        error_message: null,
      }).eq('id', batchId);

      await logAiAction('AI_GENERATE_QUESTIONS', `${result.saved} drafts for ${course.code} via ${method}`);
      setStatus(
        `${result.saved} draft${result.saved === 1 ? '' : 's'} ready for review${result.duplicates ? `; ${result.duplicates} duplicate${result.duplicates === 1 ? '' : 's'} skipped` : ''}.`,
        'success',
      );
      window.showToast(`${result.saved} AI draft${result.saved === 1 ? '' : 's'} added to the review queue.`);

      byId('ai-question-form').reset();
      byId('ai-count').value = 10;
      byId('ai-course').value = courseId;
      byId('ai-topic').value = course.topic || '';
      updateMethodFields();
      const fileStatus = byId('ai-file-status');
      if (fileStatus) fileStatus.textContent = 'Select one or more files. Text is extracted in your browser; files are not uploaded.';

      await refreshReviews();
      window.dispatchEvent(new CustomEvent('cbt:questions-changed'));
    } catch (error) {
      await failBatch(batchId, error.message);
      console.error('AI generation error', error);
      setStatus(error.message || 'Question generation failed.', 'error');
      window.showToast(error.message || 'Question generation failed.', 'error', 8000);
    } finally {
      setGenerating(false);
    }
  }

  function formatDate(value) {
    return value ? new Date(value).toLocaleString() : '';
  }

  function reviewCard(question, index) {
    const methodLabel = question.ai_batches?.method === 'topic'
      ? 'Topic'
      : question.ai_batches?.method === 'document'
        ? 'Document'
        : 'Pasted text';
    const options = [
      ['A', question.option_a],
      ['B', question.option_b],
      ['C', question.option_c],
      ['D', question.option_d],
    ];

    return `
      <article class="ai-review-item" data-id="${escape(question.id)}">
        <div class="ai-review-head">
          <label class="ai-review-check">
            <input type="checkbox" class="ai-q-check" value="${escape(question.id)}" />
            <span>Question ${index + 1}</span>
          </label>
          <div class="ai-review-meta">
            <span class="badge badge-student">${escape(question.difficulty)}</span>
            <span class="small muted">${escape(question.courses?.code || 'Course')} | ${escape(methodLabel)}</span>
          </div>
          <div class="btn-group">
            <button class="button secondary btn-sm" type="button" onclick="window.cbtAi.editDraft('${escape(question.id)}')">Edit</button>
            <button class="button danger btn-sm" type="button" onclick="window.cbtAi.rejectDraft('${escape(question.id)}')">Reject</button>
          </div>
        </div>
        <p class="ai-review-question">${escape(question.question_text)}</p>
        <ol class="ai-review-options">
          ${options.map(([letter, option]) => `
            <li class="${letter === question.correct_option ? 'correct' : ''}">
              <span class="ai-option-letter">${letter}</span>
              <span>${escape(option)}</span>
              ${letter === question.correct_option ? '<strong class="ai-answer-tag">Correct</strong>' : ''}
            </li>`).join('')}
        </ol>
        ${question.explanation ? `<p class="ai-review-explanation"><strong>Explanation:</strong> ${escape(question.explanation)}</p>` : ''}
        ${question.source_excerpt ? `<p class="ai-review-source"><strong>Source:</strong> ${escape(question.source_excerpt)}</p>` : ''}
        <p class="small muted">${escape(question.topic || 'No topic')} | Drafted ${escape(formatDate(question.created_at))}</p>
      </article>`;
  }

  function renderReviews() {
    const list = byId('ai-review-list');
    const note = byId('ai-review-note');
    const toolbar = byId('ai-review-toolbar');
    const selectAll = byId('ai-select-all');
    if (!list || !note || !toolbar) return;

    if (selectAll) selectAll.checked = false;

    if (!reviewCache.length) {
      note.textContent = 'No drafts are waiting for review.';
      toolbar.hidden = true;
      list.innerHTML = '<div class="empty-state"><h3>Review queue is clear</h3><p>Generate a batch above, then edit and approve the questions you want to publish.</p></div>';
      return;
    }

    const batchCount = new Set(reviewCache.map((question) => question.batch_id)).size;
    note.textContent = `${reviewCache.length} pending draft${reviewCache.length === 1 ? '' : 's'} across ${batchCount} batch${batchCount === 1 ? '' : 'es'}. Approving adds them to the question bank.`;
    toolbar.hidden = false;
    list.innerHTML = reviewCache.map(reviewCard).join('');
  }

  async function refreshReviews() {
    const list = byId('ai-review-list');
    const note = byId('ai-review-note');
    if (!list || !note) return;

    note.textContent = 'Loading pending drafts...';
    list.innerHTML = '<div class="skeleton skeleton-line wide"></div><div class="skeleton skeleton-line"></div><div class="skeleton skeleton-line short"></div>';

    try {
      const { data, error } = await window.supabase
        .from('ai_generated_questions')
        .select('id, batch_id, course_id, question_text, option_a, option_b, option_c, option_d, correct_option, explanation, difficulty, topic, source_excerpt, status, created_at, courses(code, name), ai_batches(method, source_name)')
        .eq('status', 'pending')
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      reviewCache = data || [];
      renderReviews();
    } catch (error) {
      console.error('AI review load error', error);
      reviewCache = [];
      note.textContent = 'The AI review queue could not be loaded. Apply the latest database schema and admin policies.';
      const toolbar = byId('ai-review-toolbar');
      if (toolbar) toolbar.hidden = true;
      list.innerHTML = `<div class="empty-state"><h3>Review queue unavailable</h3><p>${escape(error.message || 'Check the database setup.')}</p></div>`;
    }
  }

  function selectedDraftIds() {
    return [...document.querySelectorAll('.ai-q-check:checked')].map((checkbox) => checkbox.value);
  }

  function setReviewButtonsDisabled(value) {
    const approveBtn = byId('ai-approve-selected');
    const rejectBtn = byId('ai-reject-selected');
    if (approveBtn) approveBtn.disabled = value;
    if (rejectBtn) rejectBtn.disabled = value;
  }

  async function approveSelected() {
    const ids = selectedDraftIds();
    if (!ids.length) {
      window.showToast('Select at least one draft to approve.', 'warning');
      return;
    }

    const confirmed = await window.confirmDialog({
      title: 'Approve AI drafts?',
      message: `Approve ${ids.length} selected draft${ids.length === 1 ? '' : 's'} and add ${ids.length === 1 ? 'it' : 'them'} to the question bank?`,
      confirmText: 'Approve',
      danger: false,
    });
    if (!confirmed) return;

    setReviewButtonsDisabled(true);
    try {
      const { data, error } = await window.supabase.rpc('approve_ai_questions', { p_ids: ids });
      if (error) throw error;
      await logAiAction('AI_APPROVE_QUESTIONS', `${data || 0} questions approved`);
      window.showToast(`${data || 0} question${data === 1 ? '' : 's'} approved.`);
      await refreshReviews();
      window.dispatchEvent(new CustomEvent('cbt:questions-changed'));
    } catch (error) {
      console.error('AI approval error', error);
      window.showToast(error.message || 'Could not approve the selected drafts.', 'error', 7000);
    } finally {
      setReviewButtonsDisabled(false);
    }
  }

  async function rejectDrafts(ids) {
    const user = adminUser();
    const { error } = await window.supabase.from('ai_generated_questions').update({
      status: 'rejected',
      reviewed_by: user?.id,
      reviewed_at: nowIso(),
    }).in('id', ids);
    if (error) throw error;
  }

  async function rejectSelected() {
    const ids = selectedDraftIds();
    if (!ids.length) {
      window.showToast('Select at least one draft to reject.', 'warning');
      return;
    }

    const confirmed = await window.confirmDialog({
      title: 'Reject AI drafts?',
      message: `Reject ${ids.length} selected draft${ids.length === 1 ? '' : 's'}? They will not be added to the question bank.`,
      confirmText: 'Reject',
    });
    if (!confirmed) return;

    setReviewButtonsDisabled(true);
    try {
      await rejectDrafts(ids);
      await logAiAction('AI_REJECT_QUESTIONS', `${ids.length} questions rejected`);
      window.showToast(`${ids.length} draft${ids.length === 1 ? '' : 's'} rejected.`, 'success');
      await refreshReviews();
    } catch (error) {
      console.error('AI rejection error', error);
      window.showToast(error.message || 'Could not reject the selected drafts.', 'error', 7000);
    } finally {
      setReviewButtonsDisabled(false);
    }
  }

  async function rejectDraft(id) {
    const draft = reviewCache.find((question) => question.id === id);
    const confirmed = await window.confirmDialog({
      title: 'Reject this draft?',
      message: draft ? draft.question_text : 'This draft will not be added to the question bank.',
      confirmText: 'Reject',
    });
    if (!confirmed) return;

    try {
      await rejectDrafts([id]);
      await logAiAction('AI_REJECT_QUESTION', `Rejected draft ${id}`);
      window.showToast('Draft rejected.');
      await refreshReviews();
    } catch (error) {
      console.error('AI rejection error', error);
      window.showToast(error.message || 'Could not reject the draft.', 'error', 7000);
    }
  }

  function editDraft(id) {
    const draft = reviewCache.find((question) => question.id === id);
    if (!draft) {
      window.showToast('That draft is no longer in the review queue.', 'warning');
      return;
    }

    const body = byId('admin-modal-body');
    byId('admin-modal-title').textContent = 'Edit AI Draft';
    byId('admin-modal').style.display = 'flex';
    body.innerHTML = `
      <form id="ai-edit-form" class="admin-form">
        <div class="form-group">
          <label for="ai-edit-question">Question</label>
          <textarea id="ai-edit-question" rows="3" required>${escape(draft.question_text)}</textarea>
        </div>
        <div class="form-row">
          <div class="form-group"><label for="ai-edit-a">Option A</label><input id="ai-edit-a" value="${escape(draft.option_a)}" required /></div>
          <div class="form-group"><label for="ai-edit-b">Option B</label><input id="ai-edit-b" value="${escape(draft.option_b)}" required /></div>
        </div>
        <div class="form-row">
          <div class="form-group"><label for="ai-edit-c">Option C</label><input id="ai-edit-c" value="${escape(draft.option_c)}" required /></div>
          <div class="form-group"><label for="ai-edit-d">Option D</label><input id="ai-edit-d" value="${escape(draft.option_d)}" required /></div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label for="ai-edit-correct">Correct answer</label>
            <select id="ai-edit-correct">${['A', 'B', 'C', 'D'].map((letter) => `<option value="${letter}"${letter === draft.correct_option ? ' selected' : ''}>${letter}</option>`).join('')}</select>
          </div>
          <div class="form-group">
            <label for="ai-edit-difficulty">Difficulty</label>
            <select id="ai-edit-difficulty">${['easy', 'medium', 'hard'].map((level) => `<option value="${level}"${level === draft.difficulty ? ' selected' : ''}>${level}</option>`).join('')}</select>
          </div>
        </div>
        <div class="form-group"><label for="ai-edit-topic">Topic</label><input id="ai-edit-topic" value="${escape(draft.topic || '')}" /></div>
        <div class="form-group"><label for="ai-edit-explanation">Explanation</label><textarea id="ai-edit-explanation" rows="3">${escape(draft.explanation || '')}</textarea></div>
        <div class="form-actions">
          <button class="button secondary" type="button" onclick="window.closeModal()">Cancel</button>
          <button class="button primary" type="submit">Save draft</button>
        </div>
      </form>`;

    byId('ai-edit-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = event.target.querySelector('button[type="submit"]');
      button.disabled = true;
      try {
        const questionText = byId('ai-edit-question').value.trim();
        const optionA = byId('ai-edit-a').value.trim();
        const optionB = byId('ai-edit-b').value.trim();
        const optionC = byId('ai-edit-c').value.trim();
        const optionD = byId('ai-edit-d').value.trim();
        if (new Set([optionA, optionB, optionC, optionD].map((option) => option.toLowerCase())).size !== 4) {
          throw new Error('All four options must be different.');
        }

        const questionHash = await hashText(questionText);
        const [bankDuplicate, draftDuplicate] = await Promise.all([
          window.supabase.from('questions').select('id').eq('question_hash', questionHash).limit(1),
          window.supabase.from('ai_generated_questions').select('id').eq('question_hash', questionHash).neq('id', id).neq('status', 'rejected').limit(1),
        ]);
        if (bankDuplicate.error) throw bankDuplicate.error;
        if (draftDuplicate.error) throw draftDuplicate.error;
        if ((bankDuplicate.data || []).length || (draftDuplicate.data || []).length) {
          throw new Error('Another question already uses this text.');
        }

        const { data, error } = await window.supabase.from('ai_generated_questions').update({
          question_text: questionText,
          option_a: optionA,
          option_b: optionB,
          option_c: optionC,
          option_d: optionD,
          correct_option: byId('ai-edit-correct').value,
          difficulty: byId('ai-edit-difficulty').value,
          topic: byId('ai-edit-topic').value.trim() || null,
          explanation: byId('ai-edit-explanation').value.trim() || null,
          question_hash: questionHash,
        }).eq('id', id).eq('status', 'pending').select('id');
        if (error) throw error;
        if (!data?.length) throw new Error('This draft is no longer pending.');

        await logAiAction('AI_UPDATE_QUESTION', `Edited draft ${id}`);
        window.closeModal();
        window.showToast('Draft updated.');
        await refreshReviews();
      } catch (error) {
        console.error('AI draft update error', error);
        window.showToast(error.message || 'Could not update the draft.', 'error', 7000);
      } finally {
        button.disabled = false;
      }
    });
  }

  function setup() {
    if (setupDone) return;
    setupDone = true;

    byId('ai-method')?.addEventListener('change', updateMethodFields);
    byId('ai-source-file')?.addEventListener('change', async () => {
      const files = byId('ai-source-file').files || [];
      const preview = byId('ai-extracted-preview-group');
      const textarea = byId('ai-extracted-text');
      const countEl = byId('ai-extracted-count');
      const status = byId('ai-file-status');

      if (!files.length) {
        if (preview) preview.hidden = true;
        if (textarea) textarea.value = '';
        if (countEl) countEl.textContent = '0 / 500000 characters';
        if (status) status.textContent = 'Select one or more files. Text is extracted in your browser; files are not uploaded.';
        return;
      }

      const names = Array.from(files).map((f) => f.name).join(', ');
      if (status) status.textContent = `Extracting text from ${files.length} file${files.length === 1 ? '' : 's'}...`;
      try {
        const text = await extractDocumentTexts(files);
        if (!text || text.trim().length < 100) {
          throw new Error('Not enough readable text found. Scanned PDFs are not supported.');
        }
        if (textarea) textarea.value = text;
        if (preview) preview.hidden = false;
        if (countEl) countEl.textContent = `${text.length.toLocaleString()} / ${MAX_SOURCE_CHARS.toLocaleString()} characters`;
        if (status) status.textContent = `${files.length} file${files.length === 1 ? '' : 's'} extracted (${text.length.toLocaleString()} chars). Edit above if needed. [${names}]`;
      } catch (error) {
        if (preview) preview.hidden = true;
        if (textarea) textarea.value = '';
        if (countEl) countEl.textContent = '0 / 500000 characters';
        if (status) status.textContent = error.message || 'Extraction failed.';
        window.showToast(error.message || 'Could not extract text.', 'error', 8000);
      }
    });
    byId('ai-question-form')?.addEventListener('submit', handleGenerate);
    byId('ai-select-all')?.addEventListener('change', (event) => {
      document.querySelectorAll('.ai-q-check').forEach((checkbox) => { checkbox.checked = event.target.checked; });
    });
    byId('ai-approve-selected')?.addEventListener('click', approveSelected);
    byId('ai-reject-selected')?.addEventListener('click', rejectSelected);

    updateMethodFields();
    refreshReviews();
  }

  window.cbtAi = {
    setup,
    prefill,
    refreshReviews,
    setStatus,
    editDraft,
    rejectDraft,
  };
})();
