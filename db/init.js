'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const clos = require('./clos');
const questions = [
  ...require('./questions/clo1'),
  ...require('./questions/clo2'),
  ...require('./questions/clo3'),
  ...require('./questions/clo4'),
  ...require('./questions/clo5'),
];

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'iot_quiz.db');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');
const SEED_SQL_PATH = path.join(__dirname, 'seed.sql');

const VALID_LABELS = ['A', 'B', 'C', 'D'];
const VALID_DIFFICULTIES = ['easy', 'medium', 'hard'];

function validateDataset() {
  const cloCodes = new Set(clos.map((c) => c.code));
  const seenIds = new Set();
  const cloCounts = {};

  if (questions.length !== 240) {
    throw new Error(`Expected 240 questions from PDF, got ${questions.length}`);
  }

  questions.forEach((q, idx) => {
    const expectedId = idx + 1;
    if (q.id !== expectedId) {
      throw new Error(`Question sequence mismatch: expected id ${expectedId}, got ${q.id}`);
    }
    if (seenIds.has(q.id)) {
      throw new Error(`Duplicate question id: ${q.id}`);
    }
    seenIds.add(q.id);

    if (!cloCodes.has(q.clo)) {
      throw new Error(`Question #${q.id} has unknown CLO code: ${q.clo}`);
    }
    if (!Number.isInteger(q.page) || q.page < 1 || q.page > 60) {
      throw new Error(`Question #${q.id} has invalid PDF page: ${q.page}`);
    }
    if (!q.question || !q.question.trim()) {
      throw new Error(`Question #${q.id} has empty question text`);
    }
    if (!VALID_LABELS.includes(q.correct)) {
      throw new Error(`Question #${q.id} has invalid correct label: ${q.correct}`);
    }
    if (!q.explanation || q.explanation.trim().length < 20) {
      throw new Error(`Question #${q.id} explanation is missing or too short`);
    }
    if (!q.tip || q.tip.trim().length < 8) {
      throw new Error(`Question #${q.id} tip is missing or too short`);
    }
    if (!q.topic || !q.topic.trim()) {
      throw new Error(`Question #${q.id} topic is empty`);
    }
    if (!VALID_DIFFICULTIES.includes(q.difficulty)) {
      throw new Error(`Question #${q.id} invalid difficulty: ${q.difficulty}`);
    }

    for (const label of VALID_LABELS) {
      if (!q.options || !q.options[label] || !q.options[label].trim()) {
        throw new Error(`Question #${q.id} missing option ${label}`);
      }
      if (label !== q.correct) {
        if (!q.wrongReasons || !q.wrongReasons[label] || q.wrongReasons[label].trim().length < 15) {
          throw new Error(`Question #${q.id} missing wrongReason for option ${label}`);
        }
      }
    }

    cloCounts[q.clo] = (cloCounts[q.clo] || 0) + 1;
  });

  return cloCounts;
}

function sqlString(value) {
  if (value === null || value === undefined) return 'NULL';
  return `'${String(value).replace(/'/g, "''")}'`;
}

function generateSeedSql() {
  const lines = [
    '-- =====================================================================',
    '-- IoT Multiple-Choice Quiz Seed Data (240 questions, 960 options)',
    '-- Generated automatically by db/init.js from the 60-page source PDF.',
    '-- Import order: schema.sql -> seed.sql',
    '-- =====================================================================',
    '',
    'PRAGMA foreign_keys = ON;',
    'BEGIN TRANSACTION;',
    '',
    'DELETE FROM options;',
    'DELETE FROM questions;',
    'DELETE FROM clos;',
    '',
    '-- CLOs',
  ];

  for (const c of clos) {
    lines.push(
      `INSERT INTO clos (code, group_code, group_title, title, description, sort_order) VALUES (${sqlString(c.code)}, ${sqlString(c.group_code)}, ${sqlString(c.group_title)}, ${sqlString(c.title)}, ${sqlString(c.description)}, ${c.sort_order});`
    );
  }

  lines.push('', '-- Questions (240 rows)');
  for (const q of questions) {
    lines.push(
      `INSERT INTO questions (id, clo_code, page_number, question_text, correct_option, explanation, tip, topic, difficulty) VALUES (${q.id}, ${sqlString(q.clo)}, ${q.page}, ${sqlString(q.question)}, ${sqlString(q.correct)}, ${sqlString(q.explanation)}, ${sqlString(q.tip)}, ${sqlString(q.topic)}, ${sqlString(q.difficulty)});`
    );
  }

  lines.push('', '-- Options (960 rows with per-distractor wrong_reason)');
  for (const q of questions) {
    for (const label of VALID_LABELS) {
      const isCorrect = label === q.correct ? 1 : 0;
      const wrongReason = isCorrect ? null : q.wrongReasons[label];
      lines.push(
        `INSERT INTO options (question_id, label, content, is_correct, wrong_reason) VALUES (${q.id}, ${sqlString(label)}, ${sqlString(q.options[label])}, ${isCorrect}, ${sqlString(wrongReason)});`
      );
    }
  }

  lines.push('', 'COMMIT;', '');
  fs.writeFileSync(SEED_SQL_PATH, lines.join('\n'), 'utf8');
}

function initDatabase({ resetProgress = false, verbose = true } = {}) {
  const cloCounts = validateDataset();

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  const db = new DatabaseSync(DB_PATH);
  db.exec(schemaSql);

  db.exec('BEGIN TRANSACTION;');
  try {
    if (resetProgress) {
      db.exec('DELETE FROM session_answers;');
      db.exec('DELETE FROM quiz_sessions;');
      db.exec('DELETE FROM question_stats;');
    }

    const upsertClo = db.prepare(`
      INSERT INTO clos (code, group_code, group_title, title, description, sort_order)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(code) DO UPDATE SET
        group_code = excluded.group_code,
        group_title = excluded.group_title,
        title = excluded.title,
        description = excluded.description,
        sort_order = excluded.sort_order
    `);

    const upsertQuestion = db.prepare(`
      INSERT INTO questions (id, clo_code, page_number, question_text, correct_option, explanation, tip, topic, difficulty)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        clo_code = excluded.clo_code,
        page_number = excluded.page_number,
        question_text = excluded.question_text,
        correct_option = excluded.correct_option,
        explanation = excluded.explanation,
        tip = excluded.tip,
        topic = excluded.topic,
        difficulty = excluded.difficulty
    `);

    const upsertOption = db.prepare(`
      INSERT INTO options (question_id, label, content, is_correct, wrong_reason)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(question_id, label) DO UPDATE SET
        content = excluded.content,
        is_correct = excluded.is_correct,
        wrong_reason = excluded.wrong_reason
    `);

    const initStat = db.prepare(`
      INSERT OR IGNORE INTO question_stats (question_id) VALUES (?)
    `);

    for (const c of clos) {
      upsertClo.run(c.code, c.group_code, c.group_title, c.title, c.description, c.sort_order);
    }

    for (const q of questions) {
      upsertQuestion.run(
        q.id,
        q.clo,
        q.page,
        q.question,
        q.correct,
        q.explanation,
        q.tip,
        q.topic,
        q.difficulty
      );
      for (const label of VALID_LABELS) {
        const isCorrect = label === q.correct ? 1 : 0;
        upsertOption.run(q.id, label, q.options[label], isCorrect, isCorrect ? null : q.wrongReasons[label]);
      }
      initStat.run(q.id);
    }

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    db.close();
    throw err;
  }

  db.close();
  generateSeedSql();

  if (verbose) {
    console.log(`Initialized SQLite DB: ${DB_PATH}`);
    console.log(`Generated SQL seed:   ${SEED_SQL_PATH}`);
    console.log(`Total CLOs: ${clos.length} | Total Questions: ${questions.length} | Total Options: ${questions.length * 4}`);
    console.log('Distribution by CLO:', cloCounts);
  }

  return { DB_PATH, SEED_SQL_PATH, totalQuestions: questions.length, cloCounts };
}

if (require.main === module) {
  const resetProgress = process.argv.includes('--reset-progress');
  initDatabase({ resetProgress, verbose: true });
}

module.exports = { initDatabase, DB_PATH, SEED_SQL_PATH };
