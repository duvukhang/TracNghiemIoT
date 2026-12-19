-- =====================================================================
-- IoT Multiple-Choice Quiz Database Schema (SQLite)
-- Source: Ngân hàng 240 câu hỏi trắc nghiệm IoT (CLO1.1 - CLO5.4, 60 trang)
-- =====================================================================

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- 1. Course Learning Outcomes (CLO metadata)
CREATE TABLE IF NOT EXISTS clos (
    code        TEXT PRIMARY KEY,
    group_code  TEXT NOT NULL,
    group_title TEXT NOT NULL,
    title       TEXT NOT NULL,
    description TEXT NOT NULL,
    sort_order  INTEGER NOT NULL
);

-- 2. Questions bank (240 questions)
CREATE TABLE IF NOT EXISTS questions (
    id             INTEGER PRIMARY KEY,
    clo_code       TEXT NOT NULL REFERENCES clos(code) ON UPDATE CASCADE,
    page_number    INTEGER NOT NULL,
    question_text  TEXT NOT NULL,
    correct_option TEXT NOT NULL CHECK (correct_option IN ('A', 'B', 'C', 'D')),
    explanation    TEXT NOT NULL,
    tip            TEXT NOT NULL,
    topic          TEXT NOT NULL,
    difficulty     TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard'))
);

CREATE INDEX IF NOT EXISTS idx_questions_clo   ON questions(clo_code);
CREATE INDEX IF NOT EXISTS idx_questions_topic ON questions(topic);
CREATE INDEX IF NOT EXISTS idx_questions_page  ON questions(page_number);

-- 3. Options for each question (4 options per question, 960 rows total)
--    wrong_reason explains WHY that specific distractor option is incorrect.
CREATE TABLE IF NOT EXISTS options (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id  INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    label        TEXT NOT NULL CHECK (label IN ('A', 'B', 'C', 'D')),
    content      TEXT NOT NULL,
    is_correct   INTEGER NOT NULL CHECK (is_correct IN (0, 1)),
    wrong_reason TEXT,
    UNIQUE (question_id, label)
);

CREATE INDEX IF NOT EXISTS idx_options_question ON options(question_id);

-- 4. Quiz sessions (saved attempts: practice, exam, review wrong, bookmarks)
CREATE TABLE IF NOT EXISTS quiz_sessions (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    title              TEXT NOT NULL,
    mode               TEXT NOT NULL CHECK (mode IN ('practice', 'exam', 'review_wrong', 'bookmarks')),
    clo_filter         TEXT,
    topic_filter       TEXT,
    question_count     INTEGER NOT NULL,
    correct_count      INTEGER NOT NULL DEFAULT 0,
    wrong_count        INTEGER NOT NULL DEFAULT 0,
    duration_seconds   INTEGER NOT NULL DEFAULT 0,
    time_limit_seconds INTEGER,
    shuffle_questions  INTEGER NOT NULL DEFAULT 0 CHECK (shuffle_questions IN (0, 1)),
    shuffle_options    INTEGER NOT NULL DEFAULT 0 CHECK (shuffle_options IN (0, 1)),
    status             TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed')),
    started_at         TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    finished_at        TEXT
);

-- 5. Individual answers recorded inside each session
CREATE TABLE IF NOT EXISTS session_answers (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id     INTEGER NOT NULL REFERENCES quiz_sessions(id) ON DELETE CASCADE,
    question_id    INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    question_order INTEGER NOT NULL,
    option_order   TEXT NOT NULL DEFAULT 'ABCD',
    selected_label TEXT CHECK (selected_label IN ('A', 'B', 'C', 'D')),
    is_correct     INTEGER CHECK (is_correct IN (0, 1)),
    is_flagged     INTEGER NOT NULL DEFAULT 0 CHECK (is_flagged IN (0, 1)),
    answered_at    TEXT,
    UNIQUE (session_id, question_id)
);

CREATE INDEX IF NOT EXISTS idx_session_answers_session  ON session_answers(session_id);
CREATE INDEX IF NOT EXISTS idx_session_answers_question ON session_answers(question_id);

-- 6. Cumulative mastery stats, bookmarks, and personal study notes per question
CREATE TABLE IF NOT EXISTS question_stats (
    question_id         INTEGER PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
    attempts            INTEGER NOT NULL DEFAULT 0,
    correct_attempts    INTEGER NOT NULL DEFAULT 0,
    wrong_attempts      INTEGER NOT NULL DEFAULT 0,
    last_selected_label TEXT CHECK (last_selected_label IN ('A', 'B', 'C', 'D')),
    last_is_correct     INTEGER CHECK (last_is_correct IN (0, 1)),
    is_bookmarked       INTEGER NOT NULL DEFAULT 0 CHECK (is_bookmarked IN (0, 1)),
    note                TEXT NOT NULL DEFAULT '',
    updated_at          TEXT
);

-- =====================================================================
-- Useful views for analytics & wrong-answer review
-- =====================================================================

DROP VIEW IF EXISTS v_clo_progress;
CREATE VIEW v_clo_progress AS
SELECT
    c.code,
    c.group_code,
    c.group_title,
    c.title,
    c.description,
    c.sort_order,
    COUNT(q.id) AS total_questions,
    SUM(CASE WHEN COALESCE(s.attempts, 0) > 0 THEN 1 ELSE 0 END) AS attempted_questions,
    SUM(CASE WHEN COALESCE(s.last_is_correct, 0) = 1 THEN 1 ELSE 0 END) AS mastered_questions,
    SUM(CASE WHEN s.attempts > 0 AND s.last_is_correct = 0 THEN 1 ELSE 0 END) AS wrong_questions,
    SUM(CASE WHEN COALESCE(s.is_bookmarked, 0) = 1 THEN 1 ELSE 0 END) AS bookmarked_questions,
    SUM(COALESCE(s.attempts, 0)) AS total_attempts,
    SUM(COALESCE(s.correct_attempts, 0)) AS total_correct
FROM clos c
LEFT JOIN questions q ON q.clo_code = c.code
LEFT JOIN question_stats s ON s.question_id = q.id
GROUP BY c.code
ORDER BY c.sort_order;

DROP VIEW IF EXISTS v_wrong_questions;
CREATE VIEW v_wrong_questions AS
SELECT
    q.id,
    q.clo_code,
    q.page_number,
    q.topic,
    q.difficulty,
    q.question_text,
    q.correct_option,
    s.attempts,
    s.correct_attempts,
    s.wrong_attempts,
    s.last_selected_label,
    s.last_is_correct,
    s.updated_at
FROM questions q
INNER JOIN question_stats s ON s.question_id = q.id
WHERE s.wrong_attempts > 0 AND (s.last_is_correct = 0 OR s.last_is_correct IS NULL)
ORDER BY s.wrong_attempts DESC, s.updated_at DESC;
