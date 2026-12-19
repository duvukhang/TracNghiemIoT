'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { URL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const { initDatabase, DB_PATH, SEED_SQL_PATH } = require('./db/init');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const SCHEMA_SQL_PATH = path.join(ROOT, 'db', 'schema.sql');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.sql': 'application/sql; charset=utf-8',
  '.woff2': 'font/woff2',
};

if (!fs.existsSync(DB_PATH)) {
  initDatabase({ resetProgress: false, verbose: true });
}

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');

const VALID_LABELS = new Set(['A', 'B', 'C', 'D']);

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { error: message });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function shuffleArray(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function loadOptionsByQuestionIds(questionIds) {
  if (!questionIds.length) return new Map();
  const placeholders = questionIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT question_id, label, content, is_correct, wrong_reason
       FROM options
       WHERE question_id IN (${placeholders})
       ORDER BY question_id ASC, label ASC`
    )
    .all(...questionIds);

  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.question_id)) map.set(row.question_id, []);
    map.get(row.question_id).push({
      label: row.label,
      content: row.content,
      isCorrect: row.is_correct === 1,
      wrongReason: row.wrong_reason || null,
    });
  }
  return map;
}

function upsertQuestionStat(questionId, selectedLabel, isCorrect) {
  const existing = db
    .prepare('SELECT question_id FROM question_stats WHERE question_id = ?')
    .get(questionId);
  if (!existing) {
    db.prepare('INSERT INTO question_stats (question_id) VALUES (?)').run(questionId);
  }
  db.prepare(
    `UPDATE question_stats
     SET attempts = attempts + 1,
         correct_attempts = correct_attempts + ?,
         wrong_attempts = wrong_attempts + ?,
         last_selected_label = ?,
         last_is_correct = ?,
         updated_at = datetime('now', 'localtime')
     WHERE question_id = ?`
  ).run(isCorrect ? 1 : 0, isCorrect ? 0 : 1, selectedLabel, isCorrect ? 1 : 0, questionId);
}

function getOverview() {
  const cloRows = db.prepare('SELECT * FROM v_clo_progress ORDER BY sort_order').all();
  const groupMap = new Map();

  for (const row of cloRows) {
    if (!groupMap.has(row.group_code)) {
      groupMap.set(row.group_code, {
        groupCode: row.group_code,
        groupTitle: row.group_title,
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
    const g = groupMap.get(row.group_code);
    g.totalQuestions += row.total_questions;
    g.attemptedQuestions += row.attempted_questions;
    g.masteredQuestions += row.mastered_questions;
    g.wrongQuestions += row.wrong_questions;
    g.bookmarkedQuestions += row.bookmarked_questions;
    g.totalAttempts += row.total_attempts;
    g.totalCorrect += row.total_correct;

    g.subClos.push({
      code: row.code,
      title: row.title,
      description: row.description,
      totalQuestions: row.total_questions,
      attemptedQuestions: row.attempted_questions,
      masteredQuestions: row.mastered_questions,
      wrongQuestions: row.wrong_questions,
      bookmarkedQuestions: row.bookmarked_questions,
      accuracy: row.total_attempts > 0 ? Math.round((row.total_correct / row.total_attempts) * 100) : null,
    });
  }

  const cloGroups = Array.from(groupMap.values()).map((g) => ({
    ...g,
    accuracy: g.totalAttempts > 0 ? Math.round((g.totalCorrect / g.totalAttempts) * 100) : null,
  }));

  const summary = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM questions) AS total_questions,
         (SELECT COUNT(*) FROM options) AS total_options,
         (SELECT COUNT(*) FROM question_stats WHERE attempts > 0) AS attempted_questions,
         (SELECT COUNT(*) FROM question_stats WHERE last_is_correct = 1) AS mastered_questions,
         (SELECT COUNT(*) FROM v_wrong_questions) AS wrong_questions,
         (SELECT COUNT(*) FROM question_stats WHERE is_bookmarked = 1) AS bookmarked_questions,
         (SELECT COALESCE(SUM(attempts), 0) FROM question_stats) AS total_attempts,
         (SELECT COALESCE(SUM(correct_attempts), 0) FROM question_stats) AS total_correct,
         (SELECT COUNT(*) FROM quiz_sessions WHERE status = 'completed') AS completed_sessions,
         (SELECT COUNT(*) FROM quiz_sessions WHERE status = 'in_progress') AS active_sessions`
    )
    .get();

  const topics = db
    .prepare(
      `SELECT topic, COUNT(*) AS count
       FROM questions
       GROUP BY topic
       ORDER BY count DESC, topic ASC`
    )
    .all();

  const recentSessions = db
    .prepare(
      `SELECT id, title, mode, clo_filter, topic_filter, question_count,
              correct_count, wrong_count, duration_seconds, time_limit_seconds,
              status, started_at, finished_at
       FROM quiz_sessions
       ORDER BY id DESC
       LIMIT 8`
    )
    .all();

  const inProgressSession = db
    .prepare(
      `SELECT id, title, mode, question_count, started_at,
              (SELECT COUNT(*) FROM session_answers sa WHERE sa.session_id = qs.id AND sa.selected_label IS NOT NULL) AS answered_count
       FROM quiz_sessions qs
       WHERE status = 'in_progress'
       ORDER BY id DESC
       LIMIT 1`
    )
    .get();

  return {
    summary: {
      totalQuestions: summary.total_questions,
      totalOptions: summary.total_options,
      attemptedQuestions: summary.attempted_questions,
      masteredQuestions: summary.mastered_questions,
      wrongQuestions: summary.wrong_questions,
      bookmarkedQuestions: summary.bookmarked_questions,
      totalAttempts: summary.total_attempts,
      totalCorrect: summary.total_correct,
      accuracy: summary.total_attempts > 0 ? Math.round((summary.total_correct / summary.total_attempts) * 100) : null,
      completedSessions: summary.completed_sessions,
      activeSessions: summary.active_sessions,
    },
    cloGroups,
    topics,
    recentSessions,
    inProgressSession: inProgressSession || null,
  };
}

function listQuestions(searchParams) {
  const clo = (searchParams.get('clo') || '').trim();
  const topic = (searchParams.get('topic') || '').trim();
  const difficulty = (searchParams.get('difficulty') || '').trim();
  const status = (searchParams.get('status') || 'all').trim();
  const search = (searchParams.get('search') || '').trim().toLowerCase();
  const page = Math.max(1, Number(searchParams.get('page')) || 1);
  const limit = Math.min(240, Math.max(1, Number(searchParams.get('limit')) || 20));

  const conditions = [];
  const params = [];

  if (clo && clo !== 'all') {
    if (/^CLO[1-5]$/.test(clo)) {
      conditions.push('q.clo_code LIKE ?');
      params.push(`${clo}.%`);
    } else {
      conditions.push('q.clo_code = ?');
      params.push(clo);
    }
  }
  if (topic && topic !== 'all') {
    conditions.push('q.topic = ?');
    params.push(topic);
  }
  if (difficulty && difficulty !== 'all') {
    conditions.push('q.difficulty = ?');
    params.push(difficulty);
  }
  if (status === 'wrong') {
    conditions.push('COALESCE(s.wrong_attempts, 0) > 0 AND COALESCE(s.last_is_correct, 0) = 0');
  } else if (status === 'unanswered') {
    conditions.push('COALESCE(s.attempts, 0) = 0');
  } else if (status === 'mastered') {
    conditions.push('COALESCE(s.last_is_correct, 0) = 1');
  } else if (status === 'bookmarked') {
    conditions.push('COALESCE(s.is_bookmarked, 0) = 1');
  }

  if (search) {
    conditions.push(
      `(LOWER(q.question_text) LIKE ? OR LOWER(q.explanation) LIKE ? OR LOWER(q.topic) LIKE ? OR LOWER(q.clo_code) LIKE ? OR EXISTS (SELECT 1 FROM options ox WHERE ox.question_id = q.id AND LOWER(ox.content) LIKE ?))`
    );
    const like = `%${search}%`;
    params.push(like, like, like, like, like);
  }

  const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const totalRow = db
    .prepare(
      `SELECT COUNT(*) AS total
       FROM questions q
       LEFT JOIN question_stats s ON s.question_id = q.id
       ${whereSql}`
    )
    .get(...params);

  const offset = (page - 1) * limit;
  const rows = db
    .prepare(
      `SELECT q.id, q.clo_code, q.page_number, q.question_text, q.correct_option,
              q.explanation, q.tip, q.topic, q.difficulty,
              COALESCE(s.attempts, 0) AS attempts,
              COALESCE(s.correct_attempts, 0) AS correct_attempts,
              COALESCE(s.wrong_attempts, 0) AS wrong_attempts,
              s.last_selected_label,
              s.last_is_correct,
              COALESCE(s.is_bookmarked, 0) AS is_bookmarked,
              COALESCE(s.note, '') AS note
       FROM questions q
       LEFT JOIN question_stats s ON s.question_id = q.id
       ${whereSql}
       ORDER BY q.id ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  const optionMap = loadOptionsByQuestionIds(rows.map((r) => r.id));
  const items = rows.map((r) => ({
    id: r.id,
    cloCode: r.clo_code,
    pageNumber: r.page_number,
    questionText: r.question_text,
    correctOption: r.correct_option,
    explanation: r.explanation,
    tip: r.tip,
    topic: r.topic,
    difficulty: r.difficulty,
    options: optionMap.get(r.id) || [],
    stats: {
      attempts: r.attempts,
      correctAttempts: r.correct_attempts,
      wrongAttempts: r.wrong_attempts,
      lastSelectedLabel: r.last_selected_label,
      lastIsCorrect: r.last_is_correct === null ? null : r.last_is_correct === 1,
      isBookmarked: r.is_bookmarked === 1,
      note: r.note,
    },
  }));

  return {
    items,
    total: totalRow.total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(totalRow.total / limit)),
  };
}

function createSession(body) {
  const mode = ['practice', 'exam', 'review_wrong', 'bookmarks'].includes(body.mode)
    ? body.mode
    : 'practice';
  const cloFilter = body.cloFilter && body.cloFilter !== 'all' ? String(body.cloFilter).trim() : null;
  const topicFilter = body.topicFilter && body.topicFilter !== 'all' ? String(body.topicFilter).trim() : null;
  const difficultyFilter =
    body.difficultyFilter && body.difficultyFilter !== 'all' ? String(body.difficultyFilter).trim() : null;
  const shuffleQuestions = Boolean(body.shuffleQuestions);
  const shuffleOptions = Boolean(body.shuffleOptions);
  const requestedCount = body.questionCount ? Number(body.questionCount) : 20;
  const timeLimitMinutes =
    mode === 'exam' && Number(body.timeLimitMinutes) > 0 ? Math.min(180, Number(body.timeLimitMinutes)) : null;

  let questionRows = [];

  if (Array.isArray(body.questionIds) && body.questionIds.length > 0) {
    const cleanIds = [...new Set(body.questionIds.map((id) => Number(id)).filter((n) => Number.isInteger(n) && n >= 1))];
    if (cleanIds.length === 0) {
      throw Object.assign(new Error('Danh sách câu hỏi không hợp lệ.'), { status: 400 });
    }
    const placeholders = cleanIds.map(() => '?').join(',');
    questionRows = db
      .prepare(`SELECT id FROM questions WHERE id IN (${placeholders}) ORDER BY id ASC`)
      .all(...cleanIds);
  } else if (mode === 'review_wrong') {
    const conditions = ['s.wrong_attempts > 0', '(s.last_is_correct = 0 OR s.last_is_correct IS NULL)'];
    const params = [];
    if (cloFilter) {
      conditions.push(/^CLO[1-5]$/.test(cloFilter) ? 'q.clo_code LIKE ?' : 'q.clo_code = ?');
      params.push(/^CLO[1-5]$/.test(cloFilter) ? `${cloFilter}.%` : cloFilter);
    }
    questionRows = db
      .prepare(
        `SELECT q.id FROM questions q
         INNER JOIN question_stats s ON s.question_id = q.id
         WHERE ${conditions.join(' AND ')}
         ORDER BY s.wrong_attempts DESC, q.id ASC`
      )
      .all(...params);
    if (questionRows.length === 0) {
      throw Object.assign(new Error('Hiện chưa có câu sai nào cần ôn lại!'), { status: 400 });
    }
  } else if (mode === 'bookmarks') {
    questionRows = db
      .prepare(
        `SELECT q.id FROM questions q
         INNER JOIN question_stats s ON s.question_id = q.id
         WHERE s.is_bookmarked = 1
         ORDER BY q.id ASC`
      )
      .all();
    if (questionRows.length === 0) {
      throw Object.assign(new Error('Bạn chưa đánh dấu câu hỏi nào.'), { status: 400 });
    }
  } else {
    const conditions = [];
    const params = [];
    if (cloFilter) {
      conditions.push(/^CLO[1-5]$/.test(cloFilter) ? 'clo_code LIKE ?' : 'clo_code = ?');
      params.push(/^CLO[1-5]$/.test(cloFilter) ? `${cloFilter}.%` : cloFilter);
    }
    if (topicFilter) {
      conditions.push('topic = ?');
      params.push(topicFilter);
    }
    if (difficultyFilter && ['easy', 'medium', 'hard'].includes(difficultyFilter)) {
      conditions.push('difficulty = ?');
      params.push(difficultyFilter);
    }
    const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    questionRows = db.prepare(`SELECT id FROM questions ${whereSql} ORDER BY id ASC`).all(...params);
  }

  if (questionRows.length === 0) {
    throw Object.assign(new Error('Không tìm thấy câu hỏi phù hợp với bộ lọc.'), { status: 400 });
  }

  let ids = questionRows.map((r) => r.id);
  if (shuffleQuestions) {
    ids = shuffleArray(ids);
  }
  if (requestedCount > 0 && requestedCount < ids.length) {
    ids = ids.slice(0, requestedCount);
  }

  let title = body.title && String(body.title).trim();
  if (!title) {
    const modeLabel = {
      practice: 'Luyện tập',
      exam: 'Thi thử',
      review_wrong: 'Ôn lại câu sai',
      bookmarks: 'Câu đã đánh dấu',
    }[mode];
    const scope = cloFilter || topicFilter || 'Tất cả CLO';
    title = `${modeLabel} · ${scope} (${ids.length} câu)`;
  }

  db.exec('BEGIN TRANSACTION;');
  let sessionId;
  try {
    const insertRes = db
      .prepare(
        `INSERT INTO quiz_sessions
           (title, mode, clo_filter, topic_filter, question_count, time_limit_seconds, shuffle_questions, shuffle_options)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        title,
        mode,
        cloFilter,
        topicFilter,
        ids.length,
        timeLimitMinutes ? timeLimitMinutes * 60 : null,
        shuffleQuestions ? 1 : 0,
        shuffleOptions ? 1 : 0
      );
    sessionId = Number(insertRes.lastInsertRowid);

    const insertItem = db.prepare(
      `INSERT INTO session_answers (session_id, question_id, question_order, option_order)
       VALUES (?, ?, ?, ?)`
    );

    ids.forEach((qid, idx) => {
      const order = shuffleOptions ? shuffleArray(['A', 'B', 'C', 'D']).join('') : 'ABCD';
      insertItem.run(sessionId, qid, idx + 1, order);
    });

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return getSessionDetail(sessionId);
}

function getSessionDetail(sessionId) {
  const session = db.prepare('SELECT * FROM quiz_sessions WHERE id = ?').get(sessionId);
  if (!session) return null;

  const isCompleted = session.status === 'completed';
  const hideAnswers = session.mode === 'exam' && !isCompleted;

  const rows = db
    .prepare(
      `SELECT sa.question_order, sa.option_order, sa.selected_label, sa.is_correct, sa.is_flagged, sa.answered_at,
              q.id, q.clo_code, q.page_number, q.question_text, q.correct_option,
              q.explanation, q.tip, q.topic, q.difficulty,
              COALESCE(qs.is_bookmarked, 0) AS is_bookmarked,
              COALESCE(qs.note, '') AS note,
              COALESCE(qs.wrong_attempts, 0) AS wrong_attempts,
              COALESCE(qs.attempts, 0) AS total_attempts
       FROM session_answers sa
       INNER JOIN questions q ON q.id = sa.question_id
       LEFT JOIN question_stats qs ON qs.question_id = q.id
       WHERE sa.session_id = ?
       ORDER BY sa.question_order ASC`
    )
    .all(sessionId);

  const optionMap = loadOptionsByQuestionIds(rows.map((r) => r.id));

  const items = rows.map((r) => {
    const rawOptions = optionMap.get(r.id) || [];
    const byLabel = new Map(rawOptions.map((o) => [o.label, o]));
    const orderLetters = (r.option_order || 'ABCD').split('');
    const revealThis = isCompleted || (!hideAnswers && r.selected_label !== null);

    const options = orderLetters
      .map((lbl, idx) => {
        const opt = byLabel.get(lbl);
        if (!opt) return null;
        const displayLabel = ['A', 'B', 'C', 'D'][idx];
        const base = {
          originalLabel: opt.label,
          displayLabel,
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
      order: r.question_order,
      id: r.id,
      cloCode: r.clo_code,
      pageNumber: r.page_number,
      topic: r.topic,
      difficulty: r.difficulty,
      questionText: r.question_text,
      options,
      selectedLabel: r.selected_label,
      isFlagged: r.is_flagged === 1,
      isBookmarked: r.is_bookmarked === 1,
      note: r.note,
      answeredAt: r.answered_at,
      wrongAttempts: r.wrong_attempts,
      totalAttempts: r.total_attempts,
      isCorrect: hideAnswers || r.is_correct === null ? null : r.is_correct === 1,
    };

    if (revealThis) {
      item.correctOption = r.correct_option;
      item.explanation = r.explanation;
      item.tip = r.tip;
      if (r.selected_label && r.selected_label !== r.correct_option) {
        const chosen = byLabel.get(r.selected_label);
        item.selectedWrongReason = chosen ? chosen.wrongReason : null;
      } else {
        item.selectedWrongReason = null;
      }
    }

    return item;
  });

  // CLO breakdown when completed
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
      id: session.id,
      title: session.title,
      mode: session.mode,
      cloFilter: session.clo_filter,
      topicFilter: session.topic_filter,
      questionCount: session.question_count,
      correctCount: hideAnswers ? null : session.correct_count,
      wrongCount: hideAnswers ? null : session.wrong_count,
      durationSeconds: session.duration_seconds,
      timeLimitSeconds: session.time_limit_seconds,
      shuffleQuestions: session.shuffle_questions === 1,
      shuffleOptions: session.shuffle_options === 1,
      status: session.status,
      startedAt: session.started_at,
      finishedAt: session.finished_at,
    },
    items,
    cloBreakdown,
  };
}

function submitAnswer(sessionId, body) {
  const session = db.prepare('SELECT * FROM quiz_sessions WHERE id = ?').get(sessionId);
  if (!session) throw Object.assign(new Error('Không tìm thấy phiên làm bài.'), { status: 404 });
  if (session.status === 'completed') {
    throw Object.assign(new Error('Phiên làm bài này đã kết thúc.'), { status: 400 });
  }

  const questionId = Number(body.questionId);
  const selectedLabel = String(body.selectedLabel || '').toUpperCase();
  if (!Number.isInteger(questionId) || !VALID_LABELS.has(selectedLabel)) {
    throw Object.assign(new Error('Dữ liệu trả lời không hợp lệ.'), { status: 400 });
  }

  const sa = db
    .prepare('SELECT * FROM session_answers WHERE session_id = ? AND question_id = ?')
    .get(sessionId, questionId);
  if (!sa) throw Object.assign(new Error('Câu hỏi không thuộc phiên này.'), { status: 404 });

  const q = db.prepare('SELECT * FROM questions WHERE id = ?').get(questionId);
  const isCorrect = selectedLabel === q.correct_option;

  if (session.mode === 'exam') {
    db.prepare(
      `UPDATE session_answers
       SET selected_label = ?, is_correct = ?, answered_at = datetime('now', 'localtime')
       WHERE session_id = ? AND question_id = ?`
    ).run(selectedLabel, isCorrect ? 1 : 0, sessionId, questionId);

    const answeredCount = db
      .prepare('SELECT COUNT(*) AS c FROM session_answers WHERE session_id = ? AND selected_label IS NOT NULL')
      .get(sessionId).c;

    return { saved: true, selectedLabel, answeredCount };
  }

  // Immediate-feedback modes: lock after first selection so cumulative stats stay exact
  const alreadyAnswered = sa.selected_label !== null;
  if (!alreadyAnswered) {
    db.exec('BEGIN TRANSACTION;');
    try {
      db.prepare(
        `UPDATE session_answers
         SET selected_label = ?, is_correct = ?, answered_at = datetime('now', 'localtime')
         WHERE session_id = ? AND question_id = ?`
      ).run(selectedLabel, isCorrect ? 1 : 0, sessionId, questionId);

      upsertQuestionStat(questionId, selectedLabel, isCorrect);

      const counts = db
        .prepare(
          `SELECT
             SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) AS c_ok,
             SUM(CASE WHEN is_correct = 0 THEN 1 ELSE 0 END) AS c_bad
           FROM session_answers WHERE session_id = ?`
        )
        .get(sessionId);

      db.prepare('UPDATE quiz_sessions SET correct_count = ?, wrong_count = ? WHERE id = ?').run(
        counts.c_ok || 0,
        counts.c_bad || 0,
        sessionId
      );
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }

  const finalLabel = alreadyAnswered ? sa.selected_label : selectedLabel;
  const finalCorrect = finalLabel === q.correct_option;
  const rawOptions = db
    .prepare('SELECT label, content, is_correct, wrong_reason FROM options WHERE question_id = ? ORDER BY label ASC')
    .all(questionId);
  const chosenOpt = rawOptions.find((o) => o.label === finalLabel);

  return {
    saved: true,
    locked: alreadyAnswered,
    selectedLabel: finalLabel,
    isCorrect: finalCorrect,
    correctOption: q.correct_option,
    explanation: q.explanation,
    tip: q.tip,
    selectedWrongReason: finalCorrect ? null : chosenOpt ? chosenOpt.wrong_reason : null,
    optionReasons: rawOptions.map((o) => ({
      label: o.label,
      content: o.content,
      isCorrect: o.is_correct === 1,
      wrongReason: o.wrong_reason || null,
    })),
  };
}

function finishSession(sessionId, body) {
  const session = db.prepare('SELECT * FROM quiz_sessions WHERE id = ?').get(sessionId);
  if (!session) throw Object.assign(new Error('Không tìm thấy phiên làm bài.'), { status: 404 });
  if (session.status === 'completed') {
    return getSessionDetail(sessionId);
  }

  const durationSeconds = Math.max(0, Number(body.durationSeconds) || 0);

  db.exec('BEGIN TRANSACTION;');
  try {
    const answers = db
      .prepare('SELECT question_id, selected_label, is_correct FROM session_answers WHERE session_id = ?')
      .all(sessionId);

    let correctCount = 0;
    let wrongCount = 0;

    for (const a of answers) {
      if (a.selected_label === null) continue;
      const isOk = a.is_correct === 1;
      if (isOk) correctCount += 1;
      else wrongCount += 1;

      if (session.mode === 'exam') {
        upsertQuestionStat(a.question_id, a.selected_label, isOk);
      }
    }

    db.prepare(
      `UPDATE quiz_sessions
       SET status = 'completed',
           correct_count = ?,
           wrong_count = ?,
           duration_seconds = ?,
           finished_at = datetime('now', 'localtime')
       WHERE id = ?`
    ).run(correctCount, wrongCount, durationSeconds, sessionId);

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return getSessionDetail(sessionId);
}

function getDbInfo() {
  const stat = fs.statSync(DB_PATH);
  const tables = ['clos', 'questions', 'options', 'quiz_sessions', 'session_answers', 'question_stats'];
  const counts = {};
  for (const t of tables) {
    counts[t] = db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
  }
  return {
    fileName: path.basename(DB_PATH),
    sizeBytes: stat.size,
    counts,
    views: ['v_clo_progress', 'v_wrong_questions'],
    schemaFile: 'db/schema.sql',
    seedFile: 'db/seed.sql',
  };
}

function serveStaticFile(res, urlPath) {
  let reqPath = urlPath === '/' ? '/index.html' : urlPath;
  try {
    reqPath = decodeURIComponent(reqPath);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  const safePath = path.resolve(PUBLIC_DIR, `.${reqPath}`);
  if (!safePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(safePath, (err, stats) => {
    if (err || !stats.isFile()) {
      const fallback = path.join(PUBLIC_DIR, 'index.html');
      if (fs.existsSync(fallback)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        fs.createReadStream(fallback).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Not Found');
      }
      return;
    }
    const ext = path.extname(safePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(safePath).pipe(res);
  });
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method;

  try {
    if (method === 'GET' && pathname === '/api/overview') {
      return sendJson(res, 200, getOverview());
    }

    if (method === 'GET' && pathname === '/api/db-info') {
      return sendJson(res, 200, getDbInfo());
    }

    if (method === 'GET' && pathname === '/api/export/schema') {
      const sql = fs.readFileSync(SCHEMA_SQL_PATH, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/sql; charset=utf-8',
        'Content-Disposition': 'attachment; filename="schema.sql"',
      });
      return res.end(sql);
    }

    if (method === 'GET' && pathname === '/api/export/sql') {
      const sql = fs.readFileSync(SEED_SQL_PATH, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/sql; charset=utf-8',
        'Content-Disposition': 'attachment; filename="iot_quiz_seed.sql"',
      });
      return res.end(sql);
    }

    if (method === 'GET' && pathname === '/api/export/json') {
      const all = listQuestions(new URLSearchParams({ limit: '240', page: '1' }));
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="iot_questions_240.json"',
      });
      return res.end(JSON.stringify(all.items, null, 2));
    }

    if (method === 'GET' && pathname === '/api/questions') {
      return sendJson(res, 200, listQuestions(url.searchParams));
    }

    const qMatch = pathname.match(/^\/api\/questions\/(\d+)$/);
    if (method === 'GET' && qMatch) {
      const qid = Number(qMatch[1]);
      const row = db
        .prepare(
          `SELECT q.*, COALESCE(s.attempts,0) AS attempts, COALESCE(s.correct_attempts,0) AS correct_attempts,
                  COALESCE(s.wrong_attempts,0) AS wrong_attempts, s.last_selected_label, s.last_is_correct,
                  COALESCE(s.is_bookmarked,0) AS is_bookmarked, COALESCE(s.note,'') AS note
           FROM questions q LEFT JOIN question_stats s ON s.question_id = q.id WHERE q.id = ?`
        )
        .get(qid);
      if (!row) return sendError(res, 404, 'Không tìm thấy câu hỏi.');
      const opts = loadOptionsByQuestionIds([qid]).get(qid) || [];
      return sendJson(res, 200, {
        id: row.id,
        cloCode: row.clo_code,
        pageNumber: row.page_number,
        questionText: row.question_text,
        correctOption: row.correct_option,
        explanation: row.explanation,
        tip: row.tip,
        topic: row.topic,
        difficulty: row.difficulty,
        options: opts,
        stats: {
          attempts: row.attempts,
          correctAttempts: row.correct_attempts,
          wrongAttempts: row.wrong_attempts,
          lastSelectedLabel: row.last_selected_label,
          lastIsCorrect: row.last_is_correct === null ? null : row.last_is_correct === 1,
          isBookmarked: row.is_bookmarked === 1,
          note: row.note,
        },
      });
    }

    const bmMatch = pathname.match(/^\/api\/questions\/(\d+)\/bookmark$/);
    if (method === 'PATCH' && bmMatch) {
      const qid = Number(bmMatch[1]);
      const q = db.prepare('SELECT id FROM questions WHERE id = ?').get(qid);
      if (!q) return sendError(res, 404, 'Không tìm thấy câu hỏi.');
      db.prepare('INSERT OR IGNORE INTO question_stats (question_id) VALUES (?)').run(qid);
      db.prepare(
        `UPDATE question_stats
         SET is_bookmarked = CASE WHEN is_bookmarked = 1 THEN 0 ELSE 1 END,
             updated_at = datetime('now', 'localtime')
         WHERE question_id = ?`
      ).run(qid);
      const row = db.prepare('SELECT is_bookmarked FROM question_stats WHERE question_id = ?').get(qid);
      return sendJson(res, 200, { questionId: qid, isBookmarked: row.is_bookmarked === 1 });
    }

    const noteMatch = pathname.match(/^\/api\/questions\/(\d+)\/note$/);
    if (method === 'PATCH' && noteMatch) {
      const qid = Number(noteMatch[1]);
      const q = db.prepare('SELECT id FROM questions WHERE id = ?').get(qid);
      if (!q) return sendError(res, 404, 'Không tìm thấy câu hỏi.');
      const body = await readJsonBody(req);
      const note = String(body.note || '').slice(0, 1000);
      db.prepare('INSERT OR IGNORE INTO question_stats (question_id) VALUES (?)').run(qid);
      db.prepare(
        `UPDATE question_stats
         SET note = ?, updated_at = datetime('now', 'localtime')
         WHERE question_id = ?`
      ).run(note, qid);
      return sendJson(res, 200, { questionId: qid, note });
    }

    if (method === 'GET' && pathname === '/api/sessions') {
      const rows = db
        .prepare(
          `SELECT id, title, mode, clo_filter, topic_filter, question_count,
                  correct_count, wrong_count, duration_seconds, time_limit_seconds,
                  status, started_at, finished_at
           FROM quiz_sessions
           ORDER BY id DESC
           LIMIT 50`
        )
        .all();
      return sendJson(res, 200, { sessions: rows });
    }

    if (method === 'POST' && pathname === '/api/sessions') {
      const body = await readJsonBody(req);
      const detail = createSession(body);
      return sendJson(res, 201, detail);
    }

    const sMatch = pathname.match(/^\/api\/sessions\/(\d+)$/);
    if (sMatch && method === 'GET') {
      const detail = getSessionDetail(Number(sMatch[1]));
      if (!detail) return sendError(res, 404, 'Không tìm thấy phiên làm bài.');
      return sendJson(res, 200, detail);
    }

    if (sMatch && method === 'DELETE') {
      const sid = Number(sMatch[1]);
      db.prepare('DELETE FROM quiz_sessions WHERE id = ?').run(sid);
      return sendJson(res, 200, { deleted: true, id: sid });
    }

    const ansMatch = pathname.match(/^\/api\/sessions\/(\d+)\/answer$/);
    if (ansMatch && method === 'POST') {
      const body = await readJsonBody(req);
      const result = submitAnswer(Number(ansMatch[1]), body);
      return sendJson(res, 200, result);
    }

    const flagMatch = pathname.match(/^\/api\/sessions\/(\d+)\/flag$/);
    if (flagMatch && method === 'PATCH') {
      const sid = Number(flagMatch[1]);
      const body = await readJsonBody(req);
      const qid = Number(body.questionId);
      const row = db
        .prepare('SELECT is_flagged FROM session_answers WHERE session_id = ? AND question_id = ?')
        .get(sid, qid);
      if (!row) return sendError(res, 404, 'Không tìm thấy câu hỏi trong phiên.');
      const next = row.is_flagged === 1 ? 0 : 1;
      db.prepare('UPDATE session_answers SET is_flagged = ? WHERE session_id = ? AND question_id = ?').run(
        next,
        sid,
        qid
      );
      return sendJson(res, 200, { questionId: qid, isFlagged: next === 1 });
    }

    const finishMatch = pathname.match(/^\/api\/sessions\/(\d+)\/finish$/);
    if (finishMatch && method === 'POST') {
      const body = await readJsonBody(req);
      const result = finishSession(Number(finishMatch[1]), body);
      return sendJson(res, 200, result);
    }

    if (method === 'POST' && pathname === '/api/progress/reset') {
      db.exec('BEGIN TRANSACTION;');
      try {
        db.exec('DELETE FROM session_answers;');
        db.exec('DELETE FROM quiz_sessions;');
        db.exec(
          `UPDATE question_stats
           SET attempts = 0,
               correct_attempts = 0,
               wrong_attempts = 0,
               last_selected_label = NULL,
               last_is_correct = NULL,
               updated_at = datetime('now', 'localtime')`
        );
        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }
      return sendJson(res, 200, { reset: true });
    }

    return sendError(res, 404, 'API endpoint không tồn tại.');
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    return sendError(res, status, err.message || 'Lỗi máy chủ nội bộ.');
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url);
  } else {
    serveStaticFile(res, url.pathname);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`IoT Quiz Web App running at http://${HOST}:${PORT}`);
  console.log(`SQLite Database: ${DB_PATH}`);
});
