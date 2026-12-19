'use strict';

// Static client-side API adapter for GitHub Pages (no Node.js backend required).
// Persists sessions, answers, stats, bookmarks, and notes in localStorage.
(function (global) {
  const STORAGE_KEY = 'iot_quiz_lab_static_v1';
  const VALID_LABELS = ['A', 'B', 'C', 'D'];

  let datasetPromise = null;
  let dataset = null;
  let questionById = new Map();

  function nowLocal() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function loadStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          nextSessionId: parsed.nextSessionId || 1,
          sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
          stats: parsed.stats && typeof parsed.stats === 'object' ? parsed.stats : {},
        };
      }
    } catch {}
    return { nextSessionId: 1, sessions: [], stats: {} };
  }

  function saveStore(store) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  }

  function getStat(store, qid) {
    if (!store.stats[qid]) {
      store.stats[qid] = {
        attempts: 0,
        correctAttempts: 0,
        wrongAttempts: 0,
        lastSelectedLabel: null,
        lastIsCorrect: null,
        isBookmarked: false,
        note: '',
        updatedAt: null,
      };
    }
    return store.stats[qid];
  }

  function recordStat(store, qid, selectedLabel, isCorrect) {
    const s = getStat(store, qid);
    s.attempts += 1;
    if (isCorrect) s.correctAttempts += 1;
    else s.wrongAttempts += 1;
    s.lastSelectedLabel = selectedLabel;
    s.lastIsCorrect = isCorrect;
    s.updatedAt = nowLocal();
  }

  async function ensureDataset() {
    if (dataset) return dataset;
    if (!datasetPromise) {
      datasetPromise = fetch('./data/questions.json').then(async (res) => {
        if (!res.ok) throw new Error('Không tải được dữ liệu câu hỏi tĩnh (./data/questions.json).');
        const json = await res.json();
        dataset = json;
        questionById = new Map(json.questions.map((q) => [q.id, q]));
        return json;
      });
    }
    return datasetPromise;
  }

  function matchesClo(cloCode, filter) {
    if (!filter || filter === 'all') return true;
    if (/^CLO[1-5]$/.test(filter)) return cloCode.startsWith(`${filter}.`);
    return cloCode === filter;
  }

  function getOverview(store) {
    const byClo = new Map();
    for (const c of dataset.clos) {
      byClo.set(c.code, {
        ...c,
        totalQuestions: 0,
        attemptedQuestions: 0,
        masteredQuestions: 0,
        wrongQuestions: 0,
        bookmarkedQuestions: 0,
        totalAttempts: 0,
        totalCorrect: 0,
      });
    }

    let attemptedQuestions = 0;
    let masteredQuestions = 0;
    let wrongQuestions = 0;
    let bookmarkedQuestions = 0;
    let totalAttempts = 0;
    let totalCorrect = 0;
    const topicCounts = new Map();

    for (const q of dataset.questions) {
      topicCounts.set(q.topic, (topicCounts.get(q.topic) || 0) + 1);
      const st = store.stats[q.id];
      const cloRow = byClo.get(q.cloCode);
      if (cloRow) cloRow.totalQuestions += 1;

      if (st) {
        if (st.attempts > 0) {
          attemptedQuestions += 1;
          if (cloRow) cloRow.attemptedQuestions += 1;
        }
        if (st.lastIsCorrect === true) {
          masteredQuestions += 1;
          if (cloRow) cloRow.masteredQuestions += 1;
        }
        if (st.wrongAttempts > 0 && st.lastIsCorrect !== true) {
          wrongQuestions += 1;
          if (cloRow) cloRow.wrongQuestions += 1;
        }
        if (st.isBookmarked) {
          bookmarkedQuestions += 1;
          if (cloRow) cloRow.bookmarkedQuestions += 1;
        }
        totalAttempts += st.attempts;
        totalCorrect += st.correctAttempts;
        if (cloRow) {
          cloRow.totalAttempts += st.attempts;
          cloRow.totalCorrect += st.correctAttempts;
        }
      }
    }

    const groupMap = new Map();
    for (const row of byClo.values()) {
      if (!groupMap.has(row.groupCode)) {
        groupMap.set(row.groupCode, {
          groupCode: row.groupCode,
          groupTitle: row.groupTitle,
          totalQuestions: 0,
          attemptedQuestions: 0,
          masteredQuestions: 0,
          wrongQuestions: 0,
          bookmarkedQuestions: 0,
          totalAttempts: 0,
          totalCorrect: 0,
          subClos: [],
        });
      }
      const g = groupMap.get(row.groupCode);
      g.totalQuestions += row.totalQuestions;
      g.attemptedQuestions += row.attemptedQuestions;
      g.masteredQuestions += row.masteredQuestions;
      g.wrongQuestions += row.wrongQuestions;
      g.bookmarkedQuestions += row.bookmarkedQuestions;
      g.totalAttempts += row.totalAttempts;
      g.totalCorrect += row.totalCorrect;
      g.subClos.push({
        code: row.code,
        title: row.title,
        description: row.description,
        totalQuestions: row.totalQuestions,
        attemptedQuestions: row.attemptedQuestions,
        masteredQuestions: row.masteredQuestions,
        wrongQuestions: row.wrongQuestions,
        bookmarkedQuestions: row.bookmarkedQuestions,
        accuracy: row.totalAttempts > 0 ? Math.round((row.totalCorrect / row.totalAttempts) * 100) : null,
      });
    }

    const cloGroups = Array.from(groupMap.values()).map((g) => ({
      ...g,
      accuracy: g.totalAttempts > 0 ? Math.round((g.totalCorrect / g.totalAttempts) * 100) : null,
    }));

    const topics = Array.from(topicCounts.entries())
      .map(([topic, count]) => ({ topic, count }))
      .sort((a, b) => b.count - a.count || a.topic.localeCompare(b.topic, 'vi'));

    const orderedSessions = store.sessions.slice().sort((a, b) => b.id - a.id);
    const recentSessions = orderedSessions.slice(0, 8).map(toSessionSummary);
    const active = orderedSessions.find((s) => s.status === 'in_progress');
    const inProgressSession = active
      ? {
          id: active.id,
          title: active.title,
          mode: active.mode,
          question_count: active.questionCount,
          started_at: active.startedAt,
          answered_count: active.answers.filter((a) => a.selectedLabel !== null).length,
        }
      : null;

    return {
      summary: {
        totalQuestions: dataset.questions.length,
        totalOptions: dataset.meta.optionCount,
        attemptedQuestions,
        masteredQuestions,
        wrongQuestions,
        bookmarkedQuestions,
        totalAttempts,
        totalCorrect,
        accuracy: totalAttempts > 0 ? Math.round((totalCorrect / totalAttempts) * 100) : null,
        completedSessions: orderedSessions.filter((s) => s.status === 'completed').length,
        activeSessions: orderedSessions.filter((s) => s.status === 'in_progress').length,
      },
      cloGroups,
      topics,
      recentSessions,
      inProgressSession,
    };
  }

  function toSessionSummary(s) {
    return {
      id: s.id,
      title: s.title,
      mode: s.mode,
      clo_filter: s.cloFilter,
      topic_filter: s.topicFilter,
      question_count: s.questionCount,
      correct_count: s.correctCount,
      wrong_count: s.wrongCount,
      duration_seconds: s.durationSeconds,
      time_limit_seconds: s.timeLimitSeconds,
      status: s.status,
      started_at: s.startedAt,
      finished_at: s.finishedAt,
    };
  }

  function buildSessionDetail(store, s) {
    const isCompleted = s.status === 'completed';
    const hideAnswers = s.mode === 'exam' && !isCompleted;

    const items = s.answers.map((a) => {
      const q = questionById.get(a.questionId);
      const st = store.stats[a.questionId] || {};
      const byLabel = new Map(q.options.map((o) => [o.label, o]));
      const revealThis = isCompleted || (!hideAnswers && a.selectedLabel !== null);
      const orderLetters = (a.optionOrder || 'ABCD').split('');

      const options = orderLetters
        .map((lbl, idx) => {
          const opt = byLabel.get(lbl);
          if (!opt) return null;
          const base = {
            originalLabel: opt.label,
            displayLabel: VALID_LABELS[idx],
            content: opt.content,
          };
          if (revealThis) {
            base.isCorrect = opt.isCorrect;
            base.wrongReason = opt.wrongReason;
          }
          return base;
        })
        .filter(Boolean);

      const item = {
        order: a.questionOrder,
        id: q.id,
        cloCode: q.cloCode,
        pageNumber: q.pageNumber,
        topic: q.topic,
        difficulty: q.difficulty,
        questionText: q.questionText,
        options,
        selectedLabel: a.selectedLabel,
        isFlagged: Boolean(a.isFlagged),
        isBookmarked: Boolean(st.isBookmarked),
        note: st.note || '',
        answeredAt: a.answeredAt,
        wrongAttempts: st.wrongAttempts || 0,
        totalAttempts: st.attempts || 0,
        isCorrect: hideAnswers || a.isCorrect === null ? null : a.isCorrect,
      };

      if (revealThis) {
        item.correctOption = q.correctOption;
        item.explanation = q.explanation;
        item.tip = q.tip;
        if (a.selectedLabel && a.selectedLabel !== q.correctOption) {
          const chosen = byLabel.get(a.selectedLabel);
          item.selectedWrongReason = chosen ? chosen.wrongReason : null;
        } else {
          item.selectedWrongReason = null;
        }
      }

      return item;
    });

    let cloBreakdown = [];
    if (isCompleted) {
      const map = new Map();
      for (const item of items) {
        const group = item.cloCode.split('.')[0];
        if (!map.has(group)) {
          map.set(group, { groupCode: group, total: 0, correct: 0, wrong: 0, unanswered: 0 });
        }
        const g = map.get(group);
        g.total += 1;
        if (item.selectedLabel === null) g.unanswered += 1;
        else if (item.isCorrect) g.correct += 1;
        else g.wrong += 1;
      }
      cloBreakdown = Array.from(map.values()).sort((a, b) => a.groupCode.localeCompare(b.groupCode));
    }

    return {
      session: {
        id: s.id,
        title: s.title,
        mode: s.mode,
        cloFilter: s.cloFilter,
        topicFilter: s.topicFilter,
        questionCount: s.questionCount,
        correctCount: hideAnswers ? null : s.correctCount,
        wrongCount: hideAnswers ? null : s.wrongCount,
        durationSeconds: s.durationSeconds,
        timeLimitSeconds: s.timeLimitSeconds,
        shuffleQuestions: s.shuffleQuestions,
        shuffleOptions: s.shuffleOptions,
        status: s.status,
        startedAt: s.startedAt,
        finishedAt: s.finishedAt,
      },
      items,
      cloBreakdown,
    };
  }

  function listQuestions(store, params) {
    const clo = (params.get('clo') || '').trim();
    const topic = (params.get('topic') || '').trim();
    const difficulty = (params.get('difficulty') || '').trim();
    const status = (params.get('status') || 'all').trim();
    const search = (params.get('search') || '').trim().toLowerCase();
    const page = Math.max(1, Number(params.get('page')) || 1);
    const limit = Math.min(240, Math.max(1, Number(params.get('limit')) || 20));

    const filtered = dataset.questions.filter((q) => {
      if (!matchesClo(q.cloCode, clo)) return false;
      if (topic && topic !== 'all' && q.topic !== topic) return false;
      if (difficulty && difficulty !== 'all' && q.difficulty !== difficulty) return false;

      const st = store.stats[q.id];
      if (status === 'wrong' && !((st?.wrongAttempts || 0) > 0 && st?.lastIsCorrect !== true)) return false;
      if (status === 'unanswered' && (st?.attempts || 0) > 0) return false;
      if (status === 'mastered' && st?.lastIsCorrect !== true) return false;
      if (status === 'bookmarked' && !st?.isBookmarked) return false;

      if (search) {
        const hay = [
          q.questionText,
          q.explanation,
          q.topic,
          q.cloCode,
          ...q.options.map((o) => o.content),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const offset = (page - 1) * limit;
    const items = filtered.slice(offset, offset + limit).map((q) => {
      const st = store.stats[q.id] || {};
      return {
        ...q,
        stats: {
          attempts: st.attempts || 0,
          correctAttempts: st.correctAttempts || 0,
          wrongAttempts: st.wrongAttempts || 0,
          lastSelectedLabel: st.lastSelectedLabel || null,
          lastIsCorrect: st.lastIsCorrect === undefined ? null : st.lastIsCorrect,
          isBookmarked: Boolean(st.isBookmarked),
          note: st.note || '',
        },
      };
    });

    return { items, total, page, limit, totalPages };
  }

  async function staticApi(urlStr, options = {}) {
    await ensureDataset();
    const url = new URL(urlStr, 'http://static.local');
    const pathname = url.pathname;
    const method = (options.method || 'GET').toUpperCase();
    const body = options.body ? JSON.parse(options.body) : {};
    const store = loadStore();

    if (method === 'GET' && pathname === '/api/overview') {
      return getOverview(store);
    }

    if (method === 'GET' && pathname === '/api/db-info') {
      const answerCount = store.sessions.reduce((acc, s) => acc + s.answers.length, 0);
      return {
        fileName: 'questions.json + localStorage',
        sizeBytes: dataset.meta.dbSizeBytes,
        isStatic: true,
        counts: {
          clos: dataset.meta.cloCount,
          questions: dataset.meta.questionCount,
          options: dataset.meta.optionCount,
          quiz_sessions: store.sessions.length,
          session_answers: answerCount,
          question_stats: Object.keys(store.stats).length,
        },
        views: ['v_clo_progress', 'v_wrong_questions'],
      };
    }

    if (method === 'GET' && pathname === '/api/questions') {
      return listQuestions(store, url.searchParams);
    }

    const qMatch = pathname.match(/^\/api\/questions\/(\d+)$/);
    if (method === 'GET' && qMatch) {
      const q = questionById.get(Number(qMatch[1]));
      if (!q) throw new Error('Không tìm thấy câu hỏi.');
      const st = store.stats[q.id] || {};
      return {
        ...q,
        stats: {
          attempts: st.attempts || 0,
          correctAttempts: st.correctAttempts || 0,
          wrongAttempts: st.wrongAttempts || 0,
          lastSelectedLabel: st.lastSelectedLabel || null,
          lastIsCorrect: st.lastIsCorrect === undefined ? null : st.lastIsCorrect,
          isBookmarked: Boolean(st.isBookmarked),
          note: st.note || '',
        },
      };
    }

    const bmMatch = pathname.match(/^\/api\/questions\/(\d+)\/bookmark$/);
    if (method === 'PATCH' && bmMatch) {
      const qid = Number(bmMatch[1]);
      if (!questionById.has(qid)) throw new Error('Không tìm thấy câu hỏi.');
      const st = getStat(store, qid);
      st.isBookmarked = !st.isBookmarked;
      st.updatedAt = nowLocal();
      saveStore(store);
      return { questionId: qid, isBookmarked: st.isBookmarked };
    }

    const noteMatch = pathname.match(/^\/api\/questions\/(\d+)\/note$/);
    if (method === 'PATCH' && noteMatch) {
      const qid = Number(noteMatch[1]);
      if (!questionById.has(qid)) throw new Error('Không tìm thấy câu hỏi.');
      const st = getStat(store, qid);
      st.note = String(body.note || '').slice(0, 1000);
      st.updatedAt = nowLocal();
      saveStore(store);
      return { questionId: qid, note: st.note };
    }

    if (method === 'GET' && pathname === '/api/sessions') {
      return {
        sessions: store.sessions.slice().sort((a, b) => b.id - a.id).slice(0, 50).map(toSessionSummary),
      };
    }

    if (method === 'POST' && pathname === '/api/sessions') {
      const mode = ['practice', 'exam', 'review_wrong', 'bookmarks'].includes(body.mode) ? body.mode : 'practice';
      const cloFilter = body.cloFilter && body.cloFilter !== 'all' ? String(body.cloFilter).trim() : null;
      const topicFilter = body.topicFilter && body.topicFilter !== 'all' ? String(body.topicFilter).trim() : null;
      const difficultyFilter = body.difficultyFilter && body.difficultyFilter !== 'all' ? String(body.difficultyFilter).trim() : null;
      const shuffleQuestions = Boolean(body.shuffleQuestions);
      const shuffleOptions = Boolean(body.shuffleOptions);
      const requestedCount = body.questionCount ? Number(body.questionCount) : 20;
      const timeLimitMinutes = mode === 'exam' && Number(body.timeLimitMinutes) > 0 ? Math.min(180, Number(body.timeLimitMinutes)) : null;

      let pool = [];
      if (Array.isArray(body.questionIds) && body.questionIds.length > 0) {
        const cleanIds = [...new Set(body.questionIds.map(Number))];
        pool = cleanIds.map((id) => questionById.get(id)).filter(Boolean);
      } else if (mode === 'review_wrong') {
        pool = dataset.questions
          .filter((q) => {
            if (!matchesClo(q.cloCode, cloFilter)) return false;
            const st = store.stats[q.id];
            return (st?.wrongAttempts || 0) > 0 && st?.lastIsCorrect !== true;
          })
          .sort((a, b) => (store.stats[b.id]?.wrongAttempts || 0) - (store.stats[a.id]?.wrongAttempts || 0));
        if (!pool.length) throw new Error('Hiện chưa có câu sai nào cần ôn lại!');
      } else if (mode === 'bookmarks') {
        pool = dataset.questions.filter((q) => store.stats[q.id]?.isBookmarked);
        if (!pool.length) throw new Error('Bạn chưa đánh dấu câu hỏi nào.');
      } else {
        pool = dataset.questions.filter((q) => {
          if (!matchesClo(q.cloCode, cloFilter)) return false;
          if (topicFilter && q.topic !== topicFilter) return false;
          if (difficultyFilter && q.difficulty !== difficultyFilter) return false;
          return true;
        });
      }

      if (!pool.length) throw new Error('Không tìm thấy câu hỏi phù hợp với bộ lọc.');

      let ids = pool.map((q) => q.id);
      if (shuffleQuestions) ids = shuffleArray(ids);
      if (requestedCount > 0 && requestedCount < ids.length) ids = ids.slice(0, requestedCount);

      let title = body.title && String(body.title).trim();
      if (!title) {
        const modeLabel = { practice: 'Luyện tập', exam: 'Thi thử', review_wrong: 'Ôn lại câu sai', bookmarks: 'Câu đã đánh dấu' }[mode];
        title = `${modeLabel} · ${cloFilter || topicFilter || 'Tất cả CLO'} (${ids.length} câu)`;
      }

      const session = {
        id: store.nextSessionId++,
        title,
        mode,
        cloFilter,
        topicFilter,
        questionCount: ids.length,
        correctCount: 0,
        wrongCount: 0,
        durationSeconds: 0,
        timeLimitSeconds: timeLimitMinutes ? timeLimitMinutes * 60 : null,
        shuffleQuestions,
        shuffleOptions,
        status: 'in_progress',
        startedAt: nowLocal(),
        finishedAt: null,
        answers: ids.map((qid, idx) => ({
          questionId: qid,
          questionOrder: idx + 1,
          optionOrder: shuffleOptions ? shuffleArray(VALID_LABELS).join('') : 'ABCD',
          selectedLabel: null,
          isCorrect: null,
          isFlagged: false,
          answeredAt: null,
        })),
      };

      store.sessions.push(session);
      saveStore(store);
      return buildSessionDetail(store, session);
    }

    const sMatch = pathname.match(/^\/api\/sessions\/(\d+)$/);
    if (sMatch && method === 'GET') {
      const s = store.sessions.find((x) => x.id === Number(sMatch[1]));
      if (!s) throw new Error('Không tìm thấy phiên làm bài.');
      return buildSessionDetail(store, s);
    }

    if (sMatch && method === 'DELETE') {
      const sid = Number(sMatch[1]);
      store.sessions = store.sessions.filter((x) => x.id !== sid);
      saveStore(store);
      return { deleted: true, id: sid };
    }

    const ansMatch = pathname.match(/^\/api\/sessions\/(\d+)\/answer$/);
    if (ansMatch && method === 'POST') {
      const s = store.sessions.find((x) => x.id === Number(ansMatch[1]));
      if (!s) throw new Error('Không tìm thấy phiên làm bài.');
      if (s.status === 'completed') throw new Error('Phiên làm bài này đã kết thúc.');
      const qid = Number(body.questionId);
      const selectedLabel = String(body.selectedLabel || '').toUpperCase();
      const ans = s.answers.find((a) => a.questionId === qid);
      if (!ans) throw new Error('Câu hỏi không thuộc phiên này.');
      const q = questionById.get(qid);
      const isCorrect = selectedLabel === q.correctOption;

      if (s.mode === 'exam') {
        ans.selectedLabel = selectedLabel;
        ans.isCorrect = isCorrect;
        ans.answeredAt = nowLocal();
        saveStore(store);
        return {
          saved: true,
          selectedLabel,
          answeredCount: s.answers.filter((a) => a.selectedLabel !== null).length,
        };
      }

      const alreadyAnswered = ans.selectedLabel !== null;
      if (!alreadyAnswered) {
        ans.selectedLabel = selectedLabel;
        ans.isCorrect = isCorrect;
        ans.answeredAt = nowLocal();
        recordStat(store, qid, selectedLabel, isCorrect);
        s.correctCount = s.answers.filter((a) => a.isCorrect === true).length;
        s.wrongCount = s.answers.filter((a) => a.isCorrect === false).length;
        saveStore(store);
      }

      const finalLabel = ans.selectedLabel;
      const finalCorrect = finalLabel === q.correctOption;
      const chosenOpt = q.options.find((o) => o.label === finalLabel);
      return {
        saved: true,
        locked: alreadyAnswered,
        selectedLabel: finalLabel,
        isCorrect: finalCorrect,
        correctOption: q.correctOption,
        explanation: q.explanation,
        tip: q.tip,
        selectedWrongReason: finalCorrect ? null : chosenOpt ? chosenOpt.wrongReason : null,
        optionReasons: q.options,
      };
    }

    const flagMatch = pathname.match(/^\/api\/sessions\/(\d+)\/flag$/);
    if (flagMatch && method === 'PATCH') {
      const s = store.sessions.find((x) => x.id === Number(flagMatch[1]));
      if (!s) throw new Error('Không tìm thấy phiên làm bài.');
      const ans = s.answers.find((a) => a.questionId === Number(body.questionId));
      if (!ans) throw new Error('Không tìm thấy câu hỏi trong phiên.');
      ans.isFlagged = !ans.isFlagged;
      saveStore(store);
      return { questionId: ans.questionId, isFlagged: ans.isFlagged };
    }

    const finishMatch = pathname.match(/^\/api\/sessions\/(\d+)\/finish$/);
    if (finishMatch && method === 'POST') {
      const s = store.sessions.find((x) => x.id === Number(finishMatch[1]));
      if (!s) throw new Error('Không tìm thấy phiên làm bài.');
      if (s.status !== 'completed') {
        let correctCount = 0;
        let wrongCount = 0;
        for (const a of s.answers) {
          if (a.selectedLabel === null) continue;
          if (a.isCorrect) correctCount += 1;
          else wrongCount += 1;
          if (s.mode === 'exam') recordStat(store, a.questionId, a.selectedLabel, a.isCorrect);
        }
        s.status = 'completed';
        s.correctCount = correctCount;
        s.wrongCount = wrongCount;
        s.durationSeconds = Math.max(0, Number(body.durationSeconds) || 0);
        s.finishedAt = nowLocal();
        saveStore(store);
      }
      return buildSessionDetail(store, s);
    }

    if (method === 'POST' && pathname === '/api/progress/reset') {
      store.sessions = [];
      for (const qid of Object.keys(store.stats)) {
        store.stats[qid].attempts = 0;
        store.stats[qid].correctAttempts = 0;
        store.stats[qid].wrongAttempts = 0;
        store.stats[qid].lastSelectedLabel = null;
        store.stats[qid].lastIsCorrect = null;
      }
      saveStore(store);
      return { reset: true };
    }

    throw new Error('Static endpoint không tồn tại.');
  }

  global.IoTStaticApi = { request: staticApi };
})(window);
