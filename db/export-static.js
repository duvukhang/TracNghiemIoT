'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { initDatabase, DB_PATH, SEED_SQL_PATH } = require('./init');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_OUT_DIR = path.join(PUBLIC_DIR, 'data');
const EXPORT_OUT_DIR = path.join(PUBLIC_DIR, 'exports');
const SCHEMA_SQL_PATH = path.join(__dirname, 'schema.sql');

function exportStatic() {
  if (!fs.existsSync(DB_PATH)) {
    initDatabase({ resetProgress: false, verbose: false });
  }

  fs.mkdirSync(DATA_OUT_DIR, { recursive: true });
  fs.mkdirSync(EXPORT_OUT_DIR, { recursive: true });

  const db = new DatabaseSync(DB_PATH);
  const clos = db.prepare('SELECT * FROM clos ORDER BY sort_order ASC').all();
  const questionRows = db
    .prepare(
      `SELECT id, clo_code, page_number, question_text, correct_option,
              explanation, tip, topic, difficulty
       FROM questions
       ORDER BY id ASC`
    )
    .all();

  const optionRows = db
    .prepare(
      `SELECT question_id, label, content, is_correct, wrong_reason
       FROM options
       ORDER BY question_id ASC, label ASC`
    )
    .all();
  db.close();

  const optMap = new Map();
  for (const row of optionRows) {
    if (!optMap.has(row.question_id)) optMap.set(row.question_id, []);
    optMap.get(row.question_id).push({
      label: row.label,
      content: row.content,
      isCorrect: row.is_correct === 1,
      wrongReason: row.wrong_reason || null,
    });
  }

  const questions = questionRows.map((r) => ({
    id: r.id,
    cloCode: r.clo_code,
    pageNumber: r.page_number,
    questionText: r.question_text,
    correctOption: r.correct_option,
    explanation: r.explanation,
    tip: r.tip,
    topic: r.topic,
    difficulty: r.difficulty,
    options: optMap.get(r.id) || [],
  }));

  const dbStat = fs.statSync(DB_PATH);
  const payload = {
    meta: {
      sourceDb: 'data/iot_quiz.db',
      dbSizeBytes: dbStat.size,
      cloCount: clos.length,
      questionCount: questions.length,
      optionCount: optionRows.length,
      generatedAt: new Date().toISOString(),
    },
    clos: clos.map((c) => ({
      code: c.code,
      groupCode: c.group_code,
      groupTitle: c.group_title,
      title: c.title,
      description: c.description,
      sortOrder: c.sort_order,
    })),
    questions,
  };

  const outJsonPath = path.join(DATA_OUT_DIR, 'questions.json');
  fs.writeFileSync(outJsonPath, JSON.stringify(payload), 'utf8');

  fs.copyFileSync(SCHEMA_SQL_PATH, path.join(EXPORT_OUT_DIR, 'schema.sql'));
  fs.copyFileSync(SEED_SQL_PATH, path.join(EXPORT_OUT_DIR, 'iot_quiz_seed.sql'));
  fs.writeFileSync(
    path.join(EXPORT_OUT_DIR, 'iot_questions_240.json'),
    JSON.stringify(questions, null, 2),
    'utf8'
  );

  console.log(`Exported static bundle:`);
  console.log(`  - ${outJsonPath} (${questions.length} questions, ${optionRows.length} options)`);
  console.log(`  - ${EXPORT_OUT_DIR}/schema.sql, iot_quiz_seed.sql, iot_questions_240.json`);
}

if (require.main === module) {
  exportStatic();
}

module.exports = { exportStatic };
