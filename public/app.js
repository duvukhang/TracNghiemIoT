'use strict';

(() => {
  const state = {
    view: 'dashboard', // dashboard | quiz | result | bank | history
    overview: null,
    expandedClos: new Set(),
    session: null, // { session, items, cloBreakdown }
    currentIndex: 0,
    showOtherOptions: false,
    resultFilter: 'wrong', // wrong | all | flagged
    timerInterval: null,
    elapsedSeconds: 0,
    bank: {
      search: '',
      clo: 'all',
      topic: 'all',
      difficulty: 'all',
      status: 'all',
      page: 1,
      limit: 15,
      data: null,
      expandedIds: new Set(),
    },
    confirmCallback: null,
  };

  const root = document.getElementById('appRoot');
  const customModal = document.getElementById('customModal');
  const customForm = document.getElementById('customQuizForm');
  const confirmModal = document.getElementById('confirmModal');
  const toastContainer = document.getElementById('toastContainer');

  const MODE_LABEL = {
    practice: 'Luyện tập',
    exam: 'Thi thử',
    review_wrong: 'Ôn câu sai',
    bookmarks: 'Đánh dấu',
  };

  const DIFF_LABEL = {
    easy: 'Cơ bản',
    medium: 'Trung bình',
    hard: 'Nâng cao',
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDuration(totalSec) {
    const sec = Math.max(0, Math.floor(totalSec || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function showToast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type === 'error' ? 'is-error' : type === 'ok' ? 'is-ok' : ''}`;
    el.textContent = message;
    toastContainer.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  let useStaticMode =
    location.hostname.endsWith('.github.io') ||
    location.protocol === 'file:' ||
    new URLSearchParams(location.search).get('static') === '1';

  async function api(url, options = {}) {
    if (useStaticMode && window.IoTStaticApi) {
      return window.IoTStaticApi.request(url, options);
    }
    try {
      const res = await fetch(url, {
        headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
        ...options,
      });
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('application/json')) {
        if (window.IoTStaticApi) {
          useStaticMode = true;
          return window.IoTStaticApi.request(url, options);
        }
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      return data;
    } catch (err) {
      if (!useStaticMode && url === '/api/overview' && window.IoTStaticApi) {
        useStaticMode = true;
        return window.IoTStaticApi.request(url, options);
      }
      throw err;
    }
  }

  function stopTimer() {
    if (state.timerInterval) {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
    }
  }

  function startTimer() {
    stopTimer();
    if (!state.session || state.session.session.status === 'completed') return;
    const limit = state.session.session.timeLimitSeconds;
    const updateDisplay = () => {
      const pill = document.getElementById('quizTimer');
      if (!pill) return;
      if (limit) {
        const remaining = Math.max(0, limit - state.elapsedSeconds);
        pill.textContent = `⏱ ${formatDuration(remaining)}`;
        pill.classList.toggle('is-urgent', remaining <= 120);
        if (remaining === 0) {
          stopTimer();
          showToast('Hết giờ làm bài! Hệ thống đang chấm điểm…', 'info');
          finishActiveSession();
        }
      } else {
        pill.textContent = `⏱ ${formatDuration(state.elapsedSeconds)}`;
      }
    };
    updateDisplay();
    state.timerInterval = setInterval(() => {
      state.elapsedSeconds += 1;
      updateDisplay();
    }, 1000);
  }

  function setActiveNav(tab) {
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.nav === tab);
    });
  }

  function openConfirm(title, message, onOk) {
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;
    state.confirmCallback = onOk;
    confirmModal.hidden = false;
  }

  function closeConfirm() {
    confirmModal.hidden = true;
    state.confirmCallback = null;
  }

  function populateModalSelects() {
    if (!state.overview) return;
    const cloSelect = document.getElementById('cloSelect');
    const topicSelect = document.getElementById('topicSelect');

    cloSelect.innerHTML = `<option value="all">Tất cả (${state.overview.summary.totalQuestions} câu)</option>`;
    for (const g of state.overview.cloGroups) {
      const optGroup = document.createElement('optgroup');
      optGroup.label = `${g.groupCode} — ${g.groupTitle}`;
      const allOpt = document.createElement('option');
      allOpt.value = g.groupCode;
      allOpt.textContent = `Toàn bộ ${g.groupCode} (${g.totalQuestions} câu)`;
      optGroup.appendChild(allOpt);
      for (const s of g.subClos) {
        const opt = document.createElement('option');
        opt.value = s.code;
        opt.textContent = `${s.code} · ${s.title} (${s.totalQuestions} câu)`;
        optGroup.appendChild(opt);
      }
      cloSelect.appendChild(optGroup);
    }

    topicSelect.innerHTML = '<option value="all">Tất cả chủ đề</option>';
    for (const t of state.overview.topics) {
      const opt = document.createElement('option');
      opt.value = t.topic;
      opt.textContent = `${t.topic} (${t.count})`;
      topicSelect.appendChild(opt);
    }
  }

  function openCustomModal(defaults = {}) {
    populateModalSelects();
    const mode = defaults.mode || 'practice';
    customForm.querySelectorAll('input[name="mode"]').forEach((r) => {
      r.checked = r.value === mode;
    });
    document.getElementById('cloSelect').value = defaults.cloFilter || 'all';
    document.getElementById('topicSelect').value = defaults.topicFilter || 'all';
    document.getElementById('countSelect').value = String(defaults.questionCount || 20);
    document.getElementById('difficultySelect').value = defaults.difficultyFilter || 'all';
    syncModeFields();
    customModal.hidden = false;
  }

  function closeCustomModal() {
    customModal.hidden = true;
  }

  function syncModeFields() {
    const mode = customForm.querySelector('input[name="mode"]:checked')?.value || 'practice';
    document.getElementById('timerGroup').hidden = mode !== 'exam';
    document.getElementById('difficultyGroup').hidden = mode === 'exam';
  }

  // ==================== Navigation ====================
  async function loadDashboard() {
    stopTimer();
    state.view = 'dashboard';
    setActiveNav('dashboard');
    try {
      state.overview = await api('/api/overview');
      renderDashboard();
    } catch (err) {
      root.innerHTML = `<div class="empty-state"><p>Không thể tải dữ liệu: ${esc(err.message)}</p></div>`;
    }
  }

  async function startSession(config) {
    try {
      const detail = await api('/api/sessions', {
        method: 'POST',
        body: JSON.stringify(config),
      });
      state.session = detail;
      state.currentIndex = 0;
      state.elapsedSeconds = 0;
      state.showOtherOptions = false;
      state.view = 'quiz';
      setActiveNav('');
      closeCustomModal();
      renderQuiz();
      startTimer();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function openSessionById(sessionId) {
    try {
      const detail = await api(`/api/sessions/${sessionId}`);
      state.session = detail;
      state.elapsedSeconds = detail.session.durationSeconds || 0;
      state.showOtherOptions = false;
      if (detail.session.status === 'completed') {
        state.view = 'result';
        const hasWrong = detail.items.some((i) => i.selectedLabel !== null && !i.isCorrect);
        state.resultFilter = hasWrong ? 'wrong' : 'all';
        stopTimer();
        setActiveNav('');
        renderResult();
      } else {
        const firstUnanswered = detail.items.findIndex((i) => i.selectedLabel === null);
        state.currentIndex = firstUnanswered >= 0 ? firstUnanswered : 0;
        state.view = 'quiz';
        setActiveNav('');
        renderQuiz();
        startTimer();
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function loadBank(resetPage = false) {
    stopTimer();
    state.view = 'bank';
    setActiveNav('bank');
    if (resetPage) state.bank.page = 1;
    if (!state.overview) {
      state.overview = await api('/api/overview');
    }
    const qs = new URLSearchParams({
      search: state.bank.search,
      clo: state.bank.clo,
      topic: state.bank.topic,
      difficulty: state.bank.difficulty,
      status: state.bank.status,
      page: String(state.bank.page),
      limit: String(state.bank.limit),
    });
    try {
      state.bank.data = await api(`/api/questions?${qs.toString()}`);
      renderBank();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function loadHistory() {
    stopTimer();
    state.view = 'history';
    setActiveNav('history');
    try {
      const [sessionsRes, dbInfo] = await Promise.all([api('/api/sessions'), api('/api/db-info')]);
      renderHistory(sessionsRes.sessions, dbInfo);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // ==================== Dashboard Render ====================
  function renderDashboard() {
    const { summary, cloGroups, topics, recentSessions, inProgressSession } = state.overview;

    const resumeHtml = inProgressSession
      ? `
        <div class="resume-line">
          <span><strong>Đang làm dở:</strong> ${esc(inProgressSession.title)} (${inProgressSession.answered_count}/${inProgressSession.question_count} câu)</span>
          <button type="button" class="btn btn-primary btn-xs" data-open-session="${inProgressSession.id}">Tiếp tục</button>
        </div>
      `
      : '';

    const cloHtml = cloGroups
      .map((g) => {
        const donePct = g.totalQuestions ? Math.round((g.attemptedQuestions / g.totalQuestions) * 100) : 0;
        const expanded = state.expandedClos.has(g.groupCode);
        const subHtml = expanded
          ? `
            <div class="subclo-list">
              ${g.subClos
                .map(
                  (s) => `
                <div class="subclo-item">
                  <div class="subclo-info">
                    <strong title="${esc(s.title)}">${esc(s.code)} · ${esc(s.title)}</strong>
                    <small>${s.totalQuestions} câu · ${s.accuracy !== null ? `Đúng ${s.accuracy}%` : `${s.attemptedQuestions}/${s.totalQuestions}`}</small>
                  </div>
                  <button type="button" class="btn btn-soft-accent btn-xs" data-practice-clo="${esc(s.code)}">Luyện</button>
                </div>
              `
                )
                .join('')}
            </div>
          `
          : '';

        return `
          <div class="clo-row">
            <div class="clo-head">
              <div>
                <div class="clo-title-line">
                  <span class="badge badge-mono badge-accent">${esc(g.groupCode)}</span>
                  <strong>${esc(g.groupTitle)}</strong>
                </div>
                <div class="clo-meta">
                  ${g.totalQuestions} câu · ${g.masteredQuestions} đã nắm${g.wrongQuestions > 0 ? ` · <span style="color:var(--bad);font-weight:600">${g.wrongQuestions} sai</span>` : ''}
                </div>
              </div>
              <div class="progress-block">
                <div class="progress-labels">
                  <span>${donePct}%</span>
                  <span>${g.accuracy !== null ? `Đúng ${g.accuracy}%` : '—'}</span>
                </div>
                <div class="progress-bar">
                  <div class="progress-fill ${g.accuracy !== null && g.accuracy >= 80 ? 'is-ok' : ''}" style="width:${donePct}%"></div>
                </div>
              </div>
              <div class="clo-actions">
                <button type="button" class="btn btn-ghost btn-xs" data-toggle-clo="${esc(g.groupCode)}">${expanded ? 'Thu gọn' : 'Chi tiết'}</button>
                <button type="button" class="btn btn-secondary btn-xs" data-practice-clo="${esc(g.groupCode)}">Luyện</button>
              </div>
            </div>
            ${subHtml}
          </div>
        `;
      })
      .join('');

    const recentSlice = recentSessions.slice(0, 5);
    const recentHtml = recentSlice.length
      ? recentSlice
          .map((s) => {
            const pct = s.question_count ? Math.round((s.correct_count / s.question_count) * 100) : 0;
            return `
              <div class="session-row">
                <div class="session-info">
                  <strong>${esc(s.title)}</strong>
                  <small>${esc(MODE_LABEL[s.mode] || s.mode)} · ${esc(s.started_at)}${s.status === 'completed' ? ` · ${formatDuration(s.duration_seconds)}` : ''}</small>
                </div>
                <div class="session-right">
                  ${
                    s.status === 'completed'
                      ? `<span class="badge badge-mono ${pct >= 70 ? 'badge-ok' : 'badge-bad'}">${s.correct_count}/${s.question_count}</span>`
                      : `<span class="badge badge-warn">Đang làm</span>`
                  }
                  <button type="button" class="btn btn-secondary btn-xs" data-open-session="${s.id}">
                    ${s.status === 'completed' ? 'Xem' : 'Tiếp'}
                  </button>
                </div>
              </div>
            `;
          })
          .join('')
      : `<div class="empty-state" style="padding:18px 8px;">Chưa có lịch sử làm bài.</div>`;

    const topicsHtml = topics
      .slice(0, 14)
      .map(
        (t) => `
          <button type="button" class="topic-chip" data-practice-topic="${esc(t.topic)}">
            ${esc(t.topic)} <span>${t.count}</span>
          </button>
        `
      )
      .join('');

    root.innerHTML = `
      <section class="dash-panel">
        <div class="dash-top">
          <div class="dash-title">
            <h1>Ôn tập Trắc nghiệm IoT</h1>
            <p>${summary.totalQuestions} câu CLO1–CLO5 · Giải thích lỗi sai chi tiết · Lưu SQLite</p>
          </div>
          <div class="kpi-strip">
            <div class="kpi-mini">
              <strong class="is-accent">${summary.attemptedQuestions}/${summary.totalQuestions}</strong>
              <span>Đã làm</span>
            </div>
            <div class="kpi-mini">
              <strong class="${summary.accuracy !== null && summary.accuracy >= 75 ? 'is-ok' : ''}">${summary.accuracy !== null ? `${summary.accuracy}%` : '—'}</strong>
              <span>Chính xác</span>
            </div>
            <div class="kpi-mini">
              <strong class="${summary.wrongQuestions > 0 ? 'is-bad' : 'is-ok'}">${summary.wrongQuestions}</strong>
              <span>Câu sai</span>
            </div>
            <div class="kpi-mini">
              <strong>${summary.completedSessions}</strong>
              <span>Lượt thi</span>
            </div>
          </div>
        </div>

        <div class="quick-bar">
          <button type="button" class="btn btn-primary btn-sm" id="quickPracticeBtn">Luyện nhanh 20 câu</button>
          <button type="button" class="btn btn-secondary btn-sm" id="quickExamBtn">Thi thử 40 câu · 30p</button>
          <button type="button" class="btn btn-soft-danger btn-sm" id="quickWrongBtn" ${summary.wrongQuestions === 0 ? 'disabled' : ''}>
            Ôn câu sai (${summary.wrongQuestions})
          </button>
          <button type="button" class="btn btn-secondary btn-sm" id="quickBookmarkBtn" ${summary.bookmarkedQuestions === 0 ? 'disabled' : ''}>
            Đánh dấu (${summary.bookmarkedQuestions})
          </button>
        </div>

        ${resumeHtml}
      </section>

      <section class="section">
        <div class="section-header">
          <h2>Theo chuẩn đầu ra (CLO)</h2>
          <p>Nhấn "Chi tiết" để luyện riêng từng CLO1.1 → CLO5.4</p>
        </div>
        <div class="clo-list">${cloHtml}</div>
      </section>

      <div class="dashboard-split">
        <div class="card">
          <div class="card-head">
            <h3>Gần đây</h3>
            ${recentSessions.length > 0 ? `<button type="button" class="link-btn" id="viewAllHistBtn">Xem tất cả →</button>` : ''}
          </div>
          <div class="session-list">${recentHtml}</div>
        </div>
        <div class="card">
          <div class="card-head">
            <h3>Chủ đề nhanh</h3>
          </div>
          <div class="topic-chips">${topicsHtml}</div>
        </div>
      </div>
    `;

    document.getElementById('quickPracticeBtn').addEventListener('click', () => {
      startSession({ mode: 'practice', questionCount: 20, shuffleQuestions: true, shuffleOptions: false });
    });
    document.getElementById('quickExamBtn').addEventListener('click', () => {
      startSession({
        mode: 'exam',
        questionCount: 40,
        timeLimitMinutes: 30,
        shuffleQuestions: true,
        shuffleOptions: true,
      });
    });
    document.getElementById('quickWrongBtn')?.addEventListener('click', () => {
      startSession({ mode: 'review_wrong', questionCount: 240, shuffleQuestions: true, shuffleOptions: false });
    });
    document.getElementById('quickBookmarkBtn')?.addEventListener('click', () => {
      startSession({ mode: 'bookmarks', questionCount: 240, shuffleQuestions: false, shuffleOptions: false });
    });
    document.getElementById('viewAllHistBtn')?.addEventListener('click', loadHistory);

    root.querySelectorAll('[data-toggle-clo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.toggleClo;
        if (state.expandedClos.has(code)) state.expandedClos.delete(code);
        else state.expandedClos.add(code);
        renderDashboard();
      });
    });

    root.querySelectorAll('[data-practice-clo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        startSession({
          mode: 'practice',
          cloFilter: btn.dataset.practiceClo,
          questionCount: 240,
          shuffleQuestions: true,
          shuffleOptions: false,
        });
      });
    });

    root.querySelectorAll('[data-practice-topic]').forEach((btn) => {
      btn.addEventListener('click', () => {
        startSession({
          mode: 'practice',
          topicFilter: btn.dataset.practiceTopic,
          questionCount: 240,
          shuffleQuestions: false,
          shuffleOptions: false,
        });
      });
    });

    root.querySelectorAll('[data-open-session]').forEach((btn) => {
      btn.addEventListener('click', () => openSessionById(Number(btn.dataset.openSession)));
    });
  }

  // ==================== Quiz Runner ====================
  function renderExplanationPanel(item) {
    if (item.selectedLabel === null || !item.explanation) return '';

    const displayByOrig = new Map(item.options.map((o) => [o.originalLabel, o.displayLabel]));
    const selectedDisplay = displayByOrig.get(item.selectedLabel) || item.selectedLabel;
    const correctDisplay = displayByOrig.get(item.correctOption) || item.correctOption;
    const correctOpt = item.options.find((o) => o.originalLabel === item.correctOption);
    const chosenOpt = item.options.find((o) => o.originalLabel === item.selectedLabel);

    const otherOpts = item.options.filter(
      (o) => o.originalLabel !== item.correctOption && (item.isCorrect || o.originalLabel !== item.selectedLabel)
    );

    return `
      <div class="explanation-panel ${item.isCorrect ? 'is-correct' : 'is-wrong'}">
        <div class="exp-header">
          <span>
            ${
              item.isCorrect
                ? `✓ Chính xác (${correctDisplay})`
                : `✗ Sai — Bạn chọn ${selectedDisplay}, đáp án đúng là ${correctDisplay}`
            }
          </span>
          <span class="badge badge-mono">${esc(item.cloCode)}</span>
        </div>
        <div class="exp-body">
          ${
            !item.isCorrect
              ? `
                <div class="exp-line is-wrong">
                  <strong>Vì sao ${selectedDisplay} sai:</strong>${esc(chosenOpt?.wrongReason || item.selectedWrongReason || 'Phương án này chưa đúng.')}
                </div>
              `
              : ''
          }
          <div class="exp-line is-right">
            <strong>Giải thích (${correctDisplay}):</strong>${esc(item.explanation)}
          </div>
          <div class="exp-line is-tip">
            <strong>Mẹo nhớ:</strong>${esc(item.tip)}
          </div>

          <div class="exp-extras">
            <button type="button" class="link-btn" id="toggleOtherOpts">
              ${state.showOtherOptions ? '▲ Ẩn các đáp án khác' : `▼ So sánh ${otherOpts.length} đáp án còn lại`}
            </button>
            <div class="note-inline">
              <input type="text" id="qNoteInput" placeholder="Ghi chú riêng cho câu #${item.id}…" value="${esc(item.note || '')}" />
              <button type="button" class="btn btn-secondary btn-xs" id="saveNoteBtn">Lưu</button>
            </div>
          </div>

          ${
            state.showOtherOptions
              ? `
                <div class="other-options-list">
                  ${otherOpts
                    .map(
                      (o) => `
                        <div class="other-opt-item">
                          <strong>${o.displayLabel}. ${esc(o.content)}</strong>
                          <small>✗ ${esc(o.wrongReason || '')}</small>
                        </div>
                      `
                    )
                    .join('')}
                  ${
                    correctOpt
                      ? `
                        <div class="other-opt-item is-right">
                          <strong>${correctOpt.displayLabel}. ${esc(correctOpt.content)} ✓</strong>
                          <small>${esc(item.explanation)}</small>
                        </div>
                      `
                      : ''
                  }
                </div>
              `
              : ''
          }
        </div>
      </div>
    `;
  }

  function renderQuiz() {
    const { session, items } = state.session;
    const item = items[state.currentIndex];
    const isExam = session.mode === 'exam';
    const answeredCount = items.filter((i) => i.selectedLabel !== null).length;
    const correctSoFar = items.filter((i) => i.isCorrect === true).length;
    const wrongSoFar = items.filter((i) => i.isCorrect === false).length;
    const progressPct = items.length ? Math.round((answeredCount / items.length) * 100) : 0;
    const locked = !isExam && item.selectedLabel !== null;

    const optionsHtml = item.options
      .map((opt) => {
        const isChosen = item.selectedLabel === opt.originalLabel;
        let cls = '';
        let statusHtml = '';

        if (!isExam && item.selectedLabel !== null) {
          if (opt.isCorrect) {
            cls = 'is-correct';
            statusHtml = `<span class="opt-status">${isChosen ? '✓ Đúng' : '✓ Đáp án đúng'}</span>`;
          } else if (isChosen) {
            cls = 'is-wrong';
            statusHtml = `<span class="opt-status">✗ Đã chọn</span>`;
          }
        } else if (isExam && isChosen) {
          cls = 'is-selected';
          statusHtml = `<span class="opt-status" style="color:var(--accent)">Đã chọn</span>`;
        }

        return `
          <button
            type="button"
            class="option-btn ${cls}"
            data-select-orig="${opt.originalLabel}"
            ${locked ? 'disabled' : ''}
          >
            <span class="opt-key">${opt.displayLabel}</span>
            <span class="opt-body">
              <span class="opt-content">${esc(opt.content)}</span>
              ${statusHtml}
            </span>
          </button>
        `;
      })
      .join('');

    const navCellsHtml = items
      .map((it, idx) => {
        const classes = ['nav-cell'];
        if (idx === state.currentIndex) classes.push('is-current');
        if (it.isFlagged) classes.push('is-flagged');
        if (it.selectedLabel !== null) {
          if (isExam) classes.push('is-answered');
          else classes.push(it.isCorrect ? 'is-correct' : 'is-wrong');
        }
        return `<button type="button" class="${classes.join(' ')}" data-jump="${idx}">${idx + 1}</button>`;
      })
      .join('');

    root.innerHTML = `
      <div class="quiz-topbar">
        <div class="quiz-topbar-row">
          <div class="quiz-status-group">
            <button type="button" class="btn btn-ghost btn-xs" id="backHomeBtn">← Thoát</button>
            <span class="badge badge-accent">${esc(MODE_LABEL[session.mode] || session.mode)}</span>
            <span class="quiz-title-text" title="${esc(session.title)}">${esc(session.title)}</span>
          </div>
          <div class="quiz-status-group">
            ${
              !isExam
                ? `<span class="badge badge-ok">✓ ${correctSoFar}</span><span class="badge badge-bad">✗ ${wrongSoFar}</span>`
                : `<span class="badge badge-mono">${answeredCount}/${items.length}</span>`
            }
            <span class="timer-pill" id="quizTimer">⏱ ${formatDuration(state.elapsedSeconds)}</span>
            <button type="button" class="btn btn-primary btn-xs" id="finishQuizBtn">
              ${isExam ? 'Nộp bài' : 'Tổng kết'}
            </button>
          </div>
        </div>
        <div class="quiz-progress-track">
          <div class="quiz-progress-fill" style="width:${progressPct}%"></div>
        </div>
      </div>

      <div class="quiz-layout">
        <article class="question-card">
          <div class="q-meta-bar">
            <div class="q-meta-text">
              <strong class="mono" style="color:var(--text)">Câu ${state.currentIndex + 1}/${items.length}</strong>
              <span>·</span>
              <span class="badge badge-mono badge-accent">${esc(item.cloCode)}</span>
              <span class="mono">#${item.id} · Tr.${item.pageNumber}</span>
              <span>· ${esc(item.topic)}</span>
              ${item.wrongAttempts > 0 ? `<span class="badge badge-bad">Sai ${item.wrongAttempts}x</span>` : ''}
            </div>
            <div class="q-tools">
              <button type="button" class="tool-btn ${item.isFlagged ? 'is-flagged' : ''}" id="flagBtn" title="Phím F">
                ${item.isFlagged ? '⚑ Cờ' : '⚐ Cờ'}
              </button>
              <button type="button" class="tool-btn ${item.isBookmarked ? 'is-bookmarked' : ''}" id="bookmarkBtn" title="Phím B">
                ${item.isBookmarked ? '★ Lưu' : '☆ Lưu'}
              </button>
            </div>
          </div>

          <h2 class="q-text">${esc(item.questionText)}</h2>

          <div class="options-list">${optionsHtml}</div>

          ${!isExam ? renderExplanationPanel(item) : ''}

          <div class="q-footer">
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn btn-secondary btn-sm" id="prevQBtn" ${state.currentIndex === 0 ? 'disabled' : ''}>← Trước</button>
              <button type="button" class="btn btn-primary btn-sm" id="nextQBtn">
                ${state.currentIndex < items.length - 1 ? 'Tiếp →' : isExam ? 'Nộp bài' : 'Tổng kết'}
              </button>
            </div>
            <div class="kbd-hint">
              <kbd>A</kbd>–<kbd>D</kbd> / <kbd>1</kbd>–<kbd>4</kbd> chọn · <kbd>←</kbd><kbd>→</kbd> chuyển · <kbd>F</kbd> cờ
            </div>
          </div>
        </article>

        <aside class="nav-sidebar">
          <h3>
            <span>Câu hỏi</span>
            <span class="badge badge-mono">${answeredCount}/${items.length}</span>
          </h3>
          <div class="nav-grid">${navCellsHtml}</div>
          <div class="nav-legend">
            ${
              !isExam
                ? `<span class="legend-item"><span class="legend-dot ok"></span>Đúng</span><span class="legend-item"><span class="legend-dot bad"></span>Sai</span>`
                : `<span class="legend-item"><span class="legend-dot" style="background:var(--accent-soft);border-color:var(--accent-border)"></span>Đã chọn</span>`
            }
            <span class="legend-item"><span class="legend-dot"></span>Chưa</span>
            <span class="legend-item"><span class="legend-dot warn"></span>Cờ</span>
          </div>
        </aside>
      </div>
    `;

    document.getElementById('backHomeBtn').addEventListener('click', loadDashboard);
    document.getElementById('finishQuizBtn').addEventListener('click', () => {
      const unanswered = items.length - answeredCount;
      if (isExam && unanswered > 0) {
        openConfirm(
          'Xác nhận nộp bài',
          `Bạn còn ${unanswered} câu chưa trả lời. Bạn vẫn muốn nộp bài để chấm điểm và xem giải thích lỗi sai?`,
          finishActiveSession
        );
      } else {
        finishActiveSession();
      }
    });

    document.getElementById('flagBtn').addEventListener('click', toggleFlagCurrent);
    document.getElementById('bookmarkBtn').addEventListener('click', toggleBookmarkCurrent);
    document.getElementById('prevQBtn').addEventListener('click', () => moveQuestion(-1));
    document.getElementById('nextQBtn').addEventListener('click', () => {
      if (state.currentIndex < items.length - 1) moveQuestion(1);
      else document.getElementById('finishQuizBtn').click();
    });

    root.querySelectorAll('[data-select-orig]').forEach((btn) => {
      btn.addEventListener('click', () => chooseOption(btn.dataset.selectOrig));
    });

    root.querySelectorAll('[data-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.currentIndex = Number(btn.dataset.jump);
        state.showOtherOptions = false;
        renderQuiz();
      });
    });

    document.getElementById('toggleOtherOpts')?.addEventListener('click', () => {
      state.showOtherOptions = !state.showOtherOptions;
      renderQuiz();
    });

    document.getElementById('saveNoteBtn')?.addEventListener('click', async () => {
      const val = document.getElementById('qNoteInput').value;
      try {
        await api(`/api/questions/${item.id}/note`, {
          method: 'PATCH',
          body: JSON.stringify({ note: val }),
        });
        item.note = val;
        showToast('Đã lưu ghi chú vào SQLite.', 'ok');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  function moveQuestion(delta) {
    if (!state.session) return;
    const next = state.currentIndex + delta;
    if (next >= 0 && next < state.session.items.length) {
      state.currentIndex = next;
      state.showOtherOptions = false;
      renderQuiz();
    }
  }

  async function chooseOption(originalLabel) {
    if (!state.session) return;
    const { session, items } = state.session;
    const item = items[state.currentIndex];
    const isExam = session.mode === 'exam';
    if (!isExam && item.selectedLabel !== null) return;

    try {
      const res = await api(`/api/sessions/${session.id}/answer`, {
        method: 'POST',
        body: JSON.stringify({ questionId: item.id, selectedLabel: originalLabel }),
      });

      item.selectedLabel = res.selectedLabel;
      if (!isExam) {
        item.isCorrect = res.isCorrect;
        item.correctOption = res.correctOption;
        item.explanation = res.explanation;
        item.tip = res.tip;
        item.selectedWrongReason = res.selectedWrongReason;
        const mapByOrig = new Map((res.optionReasons || []).map((o) => [o.label, o]));
        for (const opt of item.options) {
          const info = mapByOrig.get(opt.originalLabel);
          if (info) {
            opt.isCorrect = info.isCorrect;
            opt.wrongReason = info.wrongReason;
          }
        }
        state.showOtherOptions = false;
      }
      renderQuiz();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function toggleFlagCurrent() {
    if (!state.session) return;
    const item = state.session.items[state.currentIndex];
    try {
      const res = await api(`/api/sessions/${state.session.session.id}/flag`, {
        method: 'PATCH',
        body: JSON.stringify({ questionId: item.id }),
      });
      item.isFlagged = res.isFlagged;
      renderQuiz();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function toggleBookmarkCurrent() {
    if (!state.session) return;
    const item = state.session.items[state.currentIndex];
    try {
      const res = await api(`/api/questions/${item.id}/bookmark`, { method: 'PATCH' });
      item.isBookmarked = res.isBookmarked;
      showToast(res.isBookmarked ? 'Đã lưu câu vào mục Đánh dấu.' : 'Đã bỏ đánh dấu câu hỏi.', 'ok');
      renderQuiz();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function finishActiveSession() {
    if (!state.session) return;
    stopTimer();
    try {
      const detail = await api(`/api/sessions/${state.session.session.id}/finish`, {
        method: 'POST',
        body: JSON.stringify({ durationSeconds: state.elapsedSeconds }),
      });
      state.session = detail;
      const hasWrong = detail.items.some((i) => i.selectedLabel !== null && !i.isCorrect);
      state.resultFilter = hasWrong ? 'wrong' : 'all';
      state.view = 'result';
      setActiveNav('');
      renderResult();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // ==================== Results & Error Review ====================
  function renderResult() {
    const { session, items, cloBreakdown } = state.session;
    const total = session.questionCount;
    const correct = session.correctCount || 0;
    const wrong = session.wrongCount || 0;
    const unanswered = total - correct - wrong;
    const pct = total ? Math.round((correct / total) * 100) : 0;
    const passed = pct >= 70;
    const wrongIds = items.filter((i) => i.selectedLabel !== null && !i.isCorrect).map((i) => i.id);
    const flaggedCount = items.filter((i) => i.isFlagged).length;

    let filtered = items;
    if (state.resultFilter === 'wrong') {
      filtered = items.filter((i) => i.selectedLabel !== null && !i.isCorrect);
    } else if (state.resultFilter === 'flagged') {
      filtered = items.filter((i) => i.isFlagged);
    }

    const breakdownHtml = cloBreakdown
      .map((g) => {
        const gPct = g.total ? Math.round((g.correct / g.total) * 100) : 0;
        return `
          <div class="breakdown-card">
            <div class="bd-top">
              <strong>${esc(g.groupCode)}</strong>
              <span>${g.correct}/${g.total} (${gPct}%)</span>
            </div>
            <div class="progress-bar">
              <div class="progress-fill ${gPct >= 70 ? 'is-ok' : ''}" style="width:${gPct}%"></div>
            </div>
          </div>
        `;
      })
      .join('');

    const cardsHtml = filtered.length
      ? filtered
          .map((item) => {
            const isWrong = item.selectedLabel !== null && !item.isCorrect;
            const isUnanswered = item.selectedLabel === null;
            const displayByOrig = new Map(item.options.map((o) => [o.originalLabel, o.displayLabel]));
            const chosenDisp = item.selectedLabel ? displayByOrig.get(item.selectedLabel) : null;
            const correctDisp = displayByOrig.get(item.correctOption);

            return `
              <div class="review-card ${isWrong ? 'is-wrong' : item.isCorrect ? 'is-correct' : ''}">
                <div class="review-card-head">
                  <div style="min-width:0;flex:1;">
                    <div class="q-meta-text">
                      <span class="mono">Câu ${item.order} · #${item.id}</span>
                      <span class="badge badge-mono badge-accent">${esc(item.cloCode)}</span>
                      <span class="mono">Tr.${item.pageNumber}</span>
                      ${
                        isUnanswered
                          ? `<span class="badge badge-warn">Bỏ qua</span>`
                          : isWrong
                            ? `<span class="badge badge-bad">Chọn ${chosenDisp} · Đúng ${correctDisp}</span>`
                            : `<span class="badge badge-ok">Đúng (${correctDisp})</span>`
                      }
                    </div>
                    <h3>${esc(item.questionText)}</h3>
                  </div>
                  <button type="button" class="tool-btn ${item.isBookmarked ? 'is-bookmarked' : ''}" data-bm-result="${item.id}">
                    ${item.isBookmarked ? '★' : '☆'}
                  </button>
                </div>

                <div class="review-detail">
                  <div class="mini-opts">
                    ${item.options
                      .map((o) => {
                        const isChosen = item.selectedLabel === o.originalLabel;
                        const cls = o.isCorrect ? 'is-right' : isChosen ? 'is-wrong' : '';
                        return `
                          <div class="mini-opt ${cls}">
                            <strong>${o.displayLabel}. ${esc(o.content)}</strong>
                            ${!o.isCorrect && o.wrongReason ? `<span class="mini-opt-reason">✗ ${esc(o.wrongReason)}</span>` : ''}
                          </div>
                        `;
                      })
                      .join('')}
                  </div>
                  <div class="exp-line is-right"><strong>Giải thích (${correctDisp}):</strong>${esc(item.explanation)}</div>
                  <div class="exp-line is-tip"><strong>Mẹo nhớ:</strong>${esc(item.tip)}</div>
                </div>
              </div>
            `;
          })
          .join('')
      : `<div class="empty-state">${state.resultFilter === 'wrong' ? 'Không có câu sai nào trong phiên này.' : 'Không có câu nào khớp bộ lọc.'}</div>`;

    root.innerHTML = `
      <section class="result-hero">
        <div class="score-circle ${passed ? 'is-pass' : 'is-fail'}">
          <strong>${pct}%</strong>
          <span>${correct}/${total}</span>
        </div>
        <div class="result-summary">
          <h1>${passed ? 'Làm bài rất tốt!' : 'Cần ôn thêm các lỗi sai bên dưới'}</h1>
          <p>${esc(session.title)} · Hoàn thành trong ${formatDuration(session.durationSeconds)}</p>
          <div class="result-stats-row">
            <span class="badge badge-ok">Đúng: ${correct}</span>
            <span class="badge badge-bad">Sai: ${wrong}</span>
            ${unanswered > 0 ? `<span class="badge badge-warn">Bỏ qua: ${unanswered}</span>` : ''}
            <span class="badge">${esc(MODE_LABEL[session.mode] || session.mode)}</span>
          </div>
        </div>
        <div class="result-actions">
          ${
            wrongIds.length > 0
              ? `<button type="button" class="btn btn-primary" id="retryWrongBtn">Làm lại ${wrongIds.length} câu sai</button>`
              : ''
          }
          <button type="button" class="btn btn-secondary" id="newQuizFromResultBtn">Tạo đề mới</button>
          <button type="button" class="btn btn-ghost" id="backDashFromResultBtn">← Về tổng quan</button>
        </div>
      </section>

      <section class="breakdown-grid">${breakdownHtml}</section>

      <section class="section">
        <div class="section-header">
          <h2>Phân tích chi tiết lỗi sai</h2>
          <div class="filter-tabs">
            <button type="button" class="filter-tab ${state.resultFilter === 'wrong' ? 'is-active' : ''}" data-rf="wrong">
              Câu sai (${wrong})
            </button>
            <button type="button" class="filter-tab ${state.resultFilter === 'all' ? 'is-active' : ''}" data-rf="all">
              Tất cả (${total})
            </button>
            <button type="button" class="filter-tab ${state.resultFilter === 'flagged' ? 'is-active' : ''}" data-rf="flagged">
              Cắm cờ (${flaggedCount})
            </button>
          </div>
        </div>
        <div class="review-list">${cardsHtml}</div>
      </section>
    `;

    document.getElementById('retryWrongBtn')?.addEventListener('click', () => {
      startSession({
        mode: 'practice',
        questionIds: wrongIds,
        title: `Ôn lại lỗi sai (${wrongIds.length} câu)`,
        shuffleQuestions: true,
        shuffleOptions: false,
      });
    });
    document.getElementById('newQuizFromResultBtn').addEventListener('click', () => openCustomModal());
    document.getElementById('backDashFromResultBtn').addEventListener('click', loadDashboard);

    root.querySelectorAll('[data-rf]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.resultFilter = btn.dataset.rf;
        renderResult();
      });
    });

    root.querySelectorAll('[data-bm-result]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const qid = Number(btn.dataset.bmResult);
        try {
          const res = await api(`/api/questions/${qid}/bookmark`, { method: 'PATCH' });
          const target = items.find((i) => i.id === qid);
          if (target) target.isBookmarked = res.isBookmarked;
          renderResult();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  // ==================== Question Bank Explorer ====================
  let searchDebounce = null;
  function renderBank() {
    const { data } = state.bank;
    const cloOpts = [
      '<option value="all">Mọi CLO</option>',
      ...state.overview.cloGroups.map(
        (g) =>
          `<optgroup label="${esc(g.groupCode)}">
            <option value="${esc(g.groupCode)}" ${state.bank.clo === g.groupCode ? 'selected' : ''}>Tất cả ${esc(g.groupCode)}</option>
            ${g.subClos
              .map(
                (s) =>
                  `<option value="${esc(s.code)}" ${state.bank.clo === s.code ? 'selected' : ''}>${esc(s.code)} · ${esc(s.title)}</option>`
              )
              .join('')}
          </optgroup>`
      ),
    ].join('');

    const topicOpts = [
      '<option value="all">Mọi chủ đề</option>',
      ...state.overview.topics.map(
        (t) =>
          `<option value="${esc(t.topic)}" ${state.bank.topic === t.topic ? 'selected' : ''}>${esc(t.topic)} (${t.count})</option>`
      ),
    ].join('');

    const itemsHtml = data.items.length
      ? data.items
          .map((q) => {
            const expanded = state.bank.expandedIds.has(q.id);
            const statBadge =
              q.stats.attempts === 0
                ? ''
                : q.stats.lastIsCorrect
                  ? `<span class="badge badge-ok">Đã nắm</span>`
                  : `<span class="badge badge-bad">Sai ${q.stats.wrongAttempts}x</span>`;

            return `
              <div class="review-card">
                <div class="review-card-head">
                  <div style="min-width:0;flex:1;">
                    <div class="q-meta-text">
                      <span class="mono">#${q.id}</span>
                      <span class="badge badge-mono badge-accent">${esc(q.cloCode)}</span>
                      <span class="mono">Tr.${q.pageNumber}</span>
                      <span>· ${esc(q.topic)}</span>
                      <span class="badge badge-mono badge-ok">Đ/a: ${q.correctOption}</span>
                      ${statBadge}
                    </div>
                    <h3>${esc(q.questionText)}</h3>
                  </div>
                  <div class="q-tools">
                    <button type="button" class="tool-btn ${q.stats.isBookmarked ? 'is-bookmarked' : ''}" data-bank-bm="${q.id}">
                      ${q.stats.isBookmarked ? '★' : '☆'}
                    </button>
                    <button type="button" class="btn btn-secondary btn-xs" data-bank-expand="${q.id}">
                      ${expanded ? 'Ẩn' : 'Giải thích'}
                    </button>
                  </div>
                </div>
                ${
                  expanded
                    ? `
                      <div class="review-detail">
                        <div class="mini-opts">
                          ${q.options
                            .map(
                              (o) => `
                                <div class="mini-opt ${o.isCorrect ? 'is-right' : ''}">
                                  <strong>${o.label}. ${esc(o.content)}</strong>
                                  ${!o.isCorrect ? `<span class="mini-opt-reason">✗ ${esc(o.wrongReason || '')}</span>` : ''}
                                </div>
                              `
                            )
                            .join('')}
                        </div>
                        <div class="exp-line is-right"><strong>Giải thích:</strong>${esc(q.explanation)}</div>
                        <div class="exp-line is-tip"><strong>Mẹo nhớ:</strong>${esc(q.tip)}</div>
                        ${q.stats.note ? `<small class="muted-text">📝 ${esc(q.stats.note)}</small>` : ''}
                      </div>
                    `
                    : ''
                }
              </div>
            `;
          })
          .join('')
      : `<div class="empty-state">Không tìm thấy câu hỏi nào phù hợp.</div>`;

    root.innerHTML = `
      <section class="section" style="margin-top:0;">
        <div class="section-header">
          <h2>Ngân hàng câu hỏi (${data.total})</h2>
          <button type="button" class="btn btn-primary btn-xs" id="practiceFilteredBtn" ${data.total === 0 ? 'disabled' : ''}>
            Luyện ${Math.min(data.total, 240)} câu lọc
          </button>
        </div>

        <div class="filters-bar">
          <input type="search" id="bankSearch" class="form-control" placeholder="Tìm MQTT, LoRaWAN, eFuse…" value="${esc(state.bank.search)}" />
          <select id="bankClo" class="form-control">${cloOpts}</select>
          <select id="bankTopic" class="form-control">${topicOpts}</select>
          <select id="bankDiff" class="form-control">
            <option value="all" ${state.bank.difficulty === 'all' ? 'selected' : ''}>Mọi mức độ</option>
            <option value="easy" ${state.bank.difficulty === 'easy' ? 'selected' : ''}>Cơ bản</option>
            <option value="medium" ${state.bank.difficulty === 'medium' ? 'selected' : ''}>Trung bình</option>
            <option value="hard" ${state.bank.difficulty === 'hard' ? 'selected' : ''}>Nâng cao</option>
          </select>
          <select id="bankStatus" class="form-control">
            <option value="all" ${state.bank.status === 'all' ? 'selected' : ''}>Tất cả</option>
            <option value="wrong" ${state.bank.status === 'wrong' ? 'selected' : ''}>Đang sai</option>
            <option value="unanswered" ${state.bank.status === 'unanswered' ? 'selected' : ''}>Chưa làm</option>
            <option value="mastered" ${state.bank.status === 'mastered' ? 'selected' : ''}>Đã nắm</option>
            <option value="bookmarked" ${state.bank.status === 'bookmarked' ? 'selected' : ''}>Đánh dấu ★</option>
          </select>
        </div>

        <div class="bank-summary-bar">
          <span>Trang ${data.page}/${data.totalPages}</span>
          <button type="button" class="link-btn" id="expandAllBankBtn">
            ${data.items.every((q) => state.bank.expandedIds.has(q.id)) ? 'Thu gọn trang này' : 'Mở giải thích cả trang'}
          </button>
        </div>

        <div class="review-list">${itemsHtml}</div>

        ${
          data.totalPages > 1
            ? `
              <div class="pagination">
                <button type="button" class="btn btn-secondary btn-sm" id="bankPrev" ${data.page <= 1 ? 'disabled' : ''}>← Trước</button>
                <span class="badge badge-mono">${data.page} / ${data.totalPages}</span>
                <button type="button" class="btn btn-secondary btn-sm" id="bankNext" ${data.page >= data.totalPages ? 'disabled' : ''}>Sau →</button>
              </div>
            `
            : ''
        }
      </section>
    `;

    const searchInput = document.getElementById('bankSearch');
    searchInput.addEventListener('input', () => {
      state.bank.search = searchInput.value;
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => loadBank(true), 260);
    });

    document.getElementById('bankClo').addEventListener('change', (e) => {
      state.bank.clo = e.target.value;
      loadBank(true);
    });
    document.getElementById('bankTopic').addEventListener('change', (e) => {
      state.bank.topic = e.target.value;
      loadBank(true);
    });
    document.getElementById('bankDiff').addEventListener('change', (e) => {
      state.bank.difficulty = e.target.value;
      loadBank(true);
    });
    document.getElementById('bankStatus').addEventListener('change', (e) => {
      state.bank.status = e.target.value;
      loadBank(true);
    });

    document.getElementById('expandAllBankBtn').addEventListener('click', () => {
      const allOpen = data.items.every((q) => state.bank.expandedIds.has(q.id));
      data.items.forEach((q) => {
        if (allOpen) state.bank.expandedIds.delete(q.id);
        else state.bank.expandedIds.add(q.id);
      });
      renderBank();
    });

    document.getElementById('practiceFilteredBtn').addEventListener('click', async () => {
      const qs = new URLSearchParams({
        search: state.bank.search,
        clo: state.bank.clo,
        topic: state.bank.topic,
        difficulty: state.bank.difficulty,
        status: state.bank.status,
        page: '1',
        limit: '240',
      });
      try {
        const res = await api(`/api/questions?${qs.toString()}`);
        const ids = res.items.map((x) => x.id);
        if (!ids.length) return showToast('Không có câu hỏi nào.', 'error');
        startSession({
          mode: 'practice',
          questionIds: ids,
          title: `Luyện bộ lọc (${ids.length} câu)`,
          shuffleQuestions: true,
          shuffleOptions: false,
        });
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    root.querySelectorAll('[data-bank-expand]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const qid = Number(btn.dataset.bankExpand);
        if (state.bank.expandedIds.has(qid)) state.bank.expandedIds.delete(qid);
        else state.bank.expandedIds.add(qid);
        renderBank();
      });
    });

    root.querySelectorAll('[data-bank-bm]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const qid = Number(btn.dataset.bankBm);
        try {
          const res = await api(`/api/questions/${qid}/bookmark`, { method: 'PATCH' });
          const target = data.items.find((x) => x.id === qid);
          if (target) target.stats.isBookmarked = res.isBookmarked;
          renderBank();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    document.getElementById('bankPrev')?.addEventListener('click', () => {
      state.bank.page -= 1;
      loadBank(false);
    });
    document.getElementById('bankNext')?.addEventListener('click', () => {
      state.bank.page += 1;
      loadBank(false);
    });
  }

  // ==================== History & DB Explorer ====================
  function renderHistory(sessions, dbInfo) {
    const dbBoxes = Object.entries(dbInfo.counts)
      .map(
        ([tbl, cnt]) => `
          <div class="db-stat-box">
            <code>${esc(tbl)}</code>
            <strong>${cnt}</strong>
          </div>
        `
      )
      .join('');

    const sessRows = sessions.length
      ? sessions
          .map((s) => {
            const pct = s.question_count ? Math.round((s.correct_count / s.question_count) * 100) : 0;
            return `
              <div class="session-row">
                <div class="session-info">
                  <strong>${esc(s.title)}</strong>
                  <small>${esc(MODE_LABEL[s.mode] || s.mode)} · ${esc(s.started_at)}${s.finished_at ? ` → ${esc(s.finished_at)}` : ''} · ${formatDuration(s.duration_seconds)}</small>
                </div>
                <div class="session-right">
                  ${
                    s.status === 'completed'
                      ? `<span class="badge badge-mono ${pct >= 70 ? 'badge-ok' : 'badge-bad'}">${s.correct_count}/${s.question_count} (${pct}%)</span>`
                      : `<span class="badge badge-warn">Đang làm</span>`
                  }
                  <button type="button" class="btn btn-secondary btn-sm" data-open-hist="${s.id}">
                    ${s.status === 'completed' ? 'Xem lại' : 'Tiếp tục'}
                  </button>
                  <button type="button" class="btn btn-ghost btn-sm" data-del-hist="${s.id}" title="Xóa phiên này">✕</button>
                </div>
              </div>
            `;
          })
          .join('')
      : `<div class="empty-state" style="padding:32px 10px;">Chưa có phiên làm bài nào được lưu.</div>`;

    const isStatic = Boolean(dbInfo.isStatic);
    const schemaHref = isStatic ? './exports/schema.sql' : '/api/export/schema';
    const sqlHref = isStatic ? './exports/iot_quiz_seed.sql' : '/api/export/sql';
    const jsonHref = isStatic ? './exports/iot_questions_240.json' : '/api/export/json';

    root.innerHTML = `
      <section class="section" style="margin-top:0;">
        <div class="section-header">
          <div>
            <h2>${isStatic ? 'Dữ liệu tĩnh · GitHub Pages' : `SQLite · data/${esc(dbInfo.fileName)}`}</h2>
            <p>${isStatic ? 'Tiến độ lưu trên trình duyệt (localStorage)' : `${formatBytes(dbInfo.sizeBytes)} · Views: ${dbInfo.views.map((v) => `<code>${esc(v)}</code>`).join(', ')}`}</p>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <a href="${schemaHref}" download="schema.sql" class="btn btn-secondary btn-xs">schema.sql</a>
            <a href="${sqlHref}" download="iot_quiz_seed.sql" class="btn btn-secondary btn-xs">seed.sql</a>
            <a href="${jsonHref}" download="iot_questions_240.json" class="btn btn-secondary btn-xs">JSON</a>
          </div>
        </div>
        <div class="db-grid">${dbBoxes}</div>
      </section>

      <section class="section">
        <div class="section-header">
          <h2>Lịch sử (${sessions.length})</h2>
          <button type="button" class="btn btn-soft-danger btn-xs" id="resetProgressBtn">Đặt lại tiến độ</button>
        </div>
        <div class="card">
          <div class="session-list">${sessRows}</div>
        </div>
      </section>
    `;

    root.querySelectorAll('[data-open-hist]').forEach((btn) => {
      btn.addEventListener('click', () => openSessionById(Number(btn.dataset.openHist)));
    });

    root.querySelectorAll('[data-del-hist]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = Number(btn.dataset.delHist);
        openConfirm('Xóa lịch sử', 'Bạn chắc chắn muốn xóa phiên làm bài này khỏi cơ sở dữ liệu?', async () => {
          try {
            await api(`/api/sessions/${sid}`, { method: 'DELETE' });
            showToast('Đã xóa phiên làm bài.', 'ok');
            loadHistory();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
    });

    document.getElementById('resetProgressBtn').addEventListener('click', () => {
      openConfirm(
        'Đặt lại toàn bộ tiến độ',
        'Thao tác này sẽ xóa tất cả lịch sử làm bài và thống kê đúng/sai (giữ nguyên bộ 240 câu hỏi và ghi chú/đánh dấu). Tiếp tục?',
        async () => {
          try {
            await api('/api/progress/reset', { method: 'POST' });
            showToast('Đã đặt lại tiến độ học.', 'ok');
            loadHistory();
          } catch (err) {
            showToast(err.message, 'error');
          }
        }
      );
    });
  }

  // ==================== Global Events ====================
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.nav;
      if (target === 'dashboard') loadDashboard();
      else if (target === 'bank') loadBank(false);
      else if (target === 'history') loadHistory();
    });
  });

  document.getElementById('openCustomBtn').addEventListener('click', () => openCustomModal());
  document.getElementById('closeCustomBtn').addEventListener('click', closeCustomModal);
  document.getElementById('cancelCustomBtn').addEventListener('click', closeCustomModal);
  customModal.addEventListener('click', (e) => {
    if (e.target === customModal) closeCustomModal();
  });

  customForm.querySelectorAll('input[name="mode"]').forEach((r) => {
    r.addEventListener('change', syncModeFields);
  });

  customForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(customForm);
    startSession({
      mode: fd.get('mode'),
      cloFilter: fd.get('cloFilter'),
      topicFilter: fd.get('topicFilter'),
      difficultyFilter: fd.get('difficultyFilter'),
      questionCount: Number(fd.get('questionCount')),
      timeLimitMinutes: Number(fd.get('timeLimitMinutes')),
      shuffleQuestions: fd.get('shuffleQuestions') === 'on',
      shuffleOptions: fd.get('shuffleOptions') === 'on',
    });
  });

  document.getElementById('confirmCloseBtn').addEventListener('click', closeConfirm);
  document.getElementById('confirmCancelBtn').addEventListener('click', closeConfirm);
  document.getElementById('confirmOkBtn').addEventListener('click', () => {
    const fn = state.confirmCallback;
    closeConfirm();
    if (typeof fn === 'function') fn();
  });
  confirmModal.addEventListener('click', (e) => {
    if (e.target === confirmModal) closeConfirm();
  });

  // Theme toggle
  const savedTheme = localStorage.getItem('iot-quiz-theme');
  if (savedTheme === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
  document.getElementById('themeToggle').addEventListener('click', () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    if (isDark) {
      document.documentElement.removeAttribute('data-theme');
      localStorage.setItem('iot-quiz-theme', 'light');
    } else {
      document.documentElement.setAttribute('data-theme', 'dark');
      localStorage.setItem('iot-quiz-theme', 'dark');
    }
  });

  // Keyboard shortcuts during Quiz
  document.addEventListener('keydown', (e) => {
    if (state.view !== 'quiz' || !state.session) return;
    if (!customModal.hidden || !confirmModal.hidden) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    const item = state.session.items[state.currentIndex];
    const key = e.key.toLowerCase();

    const mapIndex = { a: 0, b: 1, c: 2, d: 3, '1': 0, '2': 1, '3': 2, '4': 3 };
    if (key in mapIndex) {
      const opt = item.options[mapIndex[key]];
      if (opt) chooseOption(opt.originalLabel);
    } else if (e.key === 'ArrowRight') {
      moveQuestion(1);
    } else if (e.key === 'ArrowLeft') {
      moveQuestion(-1);
    } else if (key === 'f') {
      toggleFlagCurrent();
    } else if (key === 'b') {
      toggleBookmarkCurrent();
    } else if (e.key === 'Enter' && item.selectedLabel !== null && state.session.session.mode !== 'exam') {
      if (state.currentIndex < state.session.items.length - 1) moveQuestion(1);
    }
  });

  // Boot
  loadDashboard();
})();
