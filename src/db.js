const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const dbPath = process.env.DB_PATH || path.join(dataDir, 'tuition.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS batches (
  id          INTEGER PRIMARY KEY,
  class       INTEGER NOT NULL,
  division    TEXT NOT NULL,
  monthly_fee INTEGER NOT NULL DEFAULT 2500,
  UNIQUE (class, division)
);

CREATE TABLE IF NOT EXISTS students (
  id           INTEGER PRIMARY KEY,
  roll_no      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name         TEXT NOT NULL,
  batch_id     INTEGER NOT NULL REFERENCES batches(id),
  parent_name  TEXT,
  phone        TEXT,
  joined_on    TEXT NOT NULL,
  fee_override INTEGER,
  active       INTEGER NOT NULL DEFAULT 1,
  left_on      TEXT,
  notes        TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_students_batch ON students(batch_id);

CREATE TABLE IF NOT EXISTS users (
  id             INTEGER PRIMARY KEY,
  username       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash  TEXT NOT NULL,
  name           TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('admin','teacher','student')),
  student_id     INTEGER REFERENCES students(id) ON DELETE CASCADE,
  active         INTEGER NOT NULL DEFAULT 1,
  must_change_pw INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS teacher_batches (
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  batch_id INTEGER NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, batch_id)
);

CREATE TABLE IF NOT EXISTS dues (
  id         INTEGER PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  period     TEXT NOT NULL,          -- YYYY-MM
  amount     INTEGER NOT NULL,
  UNIQUE (student_id, period)
);
CREATE INDEX IF NOT EXISTS idx_dues_period ON dues(period);

CREATE TABLE IF NOT EXISTS payments (
  id             INTEGER PRIMARY KEY,
  receipt_no     TEXT NOT NULL UNIQUE,
  student_id     INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  amount         INTEGER NOT NULL CHECK (amount > 0),
  mode           TEXT NOT NULL CHECK (mode IN ('Cash','UPI')),
  paid_on        TEXT NOT NULL,      -- YYYY-MM-DD
  note           TEXT,
  months_covered TEXT,
  balance_after  INTEGER,
  collected_by   INTEGER REFERENCES users(id),
  voided         INTEGER NOT NULL DEFAULT 0,
  void_reason    TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(paid_on);
CREATE INDEX IF NOT EXISTS idx_payments_student ON payments(student_id);

CREATE TABLE IF NOT EXISTS attendance (
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  date       TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('P','A')),
  marked_by  INTEGER REFERENCES users(id),
  marked_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (student_id, date)
);
CREATE INDEX IF NOT EXISTS idx_att_date ON attendance(date);

CREATE TABLE IF NOT EXISTS tests (
  id         INTEGER PRIMARY KEY,
  batch_id   INTEGER NOT NULL REFERENCES batches(id),
  name       TEXT NOT NULL,
  subject    TEXT NOT NULL,
  test_date  TEXT NOT NULL,
  max_marks  REAL NOT NULL CHECK (max_marks > 0),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS marks (
  test_id    INTEGER NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  score      REAL,
  absent     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (test_id, student_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  sid     TEXT PRIMARY KEY,
  sess    TEXT NOT NULL,
  expires INTEGER NOT NULL
);
`);

// ---- First-run defaults -------------------------------------------------
const defaults = {
  center_name: 'My Tuition Center',
  center_address: '',
  center_phone: '',
  receipt_prefix: 'RCT',
  default_fee: '2500',
};
const insSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
for (const [k, v] of Object.entries(defaults)) insSetting.run(k, v);

if (db.prepare('SELECT COUNT(*) c FROM batches').get().c === 0) {
  const ins = db.prepare('INSERT INTO batches (class, division, monthly_fee) VALUES (?, ?, ?)');
  const fee = Number(defaults.default_fee);
  db.transaction(() => {
    for (const cls of [8, 9, 10]) for (const div of ['A', 'B', 'C', 'D']) ins.run(cls, div, fee);
  })();
}

function getSettings() {
  const out = {};
  for (const r of db.prepare('SELECT key, value FROM settings').all()) out[r.key] = r.value;
  return out;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}

function batchLabel(b) {
  return b ? `${b.class}-${b.division}` : '';
}
function allBatches() {
  return db.prepare('SELECT * FROM batches ORDER BY class, division').all()
    .map(b => ({ ...b, label: batchLabel(b) }));
}

module.exports = { db, getSettings, setSetting, allBatches, batchLabel };
