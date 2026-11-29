const express = require('express');
const { db, allBatches } = require('../db');
const auth = require('../auth');
const D = require('../dates');

const r = express.Router();
r.use('/tests', auth.requireRole('admin', 'teacher'));

function myBatches(user) {
  const all = allBatches();
  return user.role === 'admin' ? all : all.filter(b => user.batchIds.includes(b.id));
}
function loadTest(req) {
  const t = db.prepare('SELECT t.*, b.class, b.division FROM tests t JOIN batches b ON b.id = t.batch_id WHERE t.id = ?').get(req.params.id);
  if (!t || !auth.canUseBatch(req.user, t.batch_id)) return null;
  return { ...t, batch: `${t.class}-${t.division}` };
}

r.get('/tests', (req, res) => {
  const batches = myBatches(req.user);
  const batchId = Number(req.query.batch) || null;
  const ids = batchId && batches.some(b => b.id === batchId) ? [batchId] : batches.map(b => b.id);
  const tests = ids.length ? db.prepare(`SELECT t.*, b.class, b.division,
      (SELECT COUNT(*) FROM marks m WHERE m.test_id = t.id AND (m.score IS NOT NULL OR m.absent = 1)) entered,
      (SELECT AVG(m.score) FROM marks m WHERE m.test_id = t.id AND m.absent = 0 AND m.score IS NOT NULL) avg
    FROM tests t JOIN batches b ON b.id = t.batch_id WHERE t.batch_id IN (${ids.map(() => '?').join(',')})
    ORDER BY t.test_date DESC, t.id DESC LIMIT 200`).all(...ids) : [];
  res.render('tests/list', { title: 'Tests & marks', tests, batches, batchId });
});

r.get('/tests/new', (req, res) => {
  res.render('tests/form', { title: 'New test', batches: myBatches(req.user), t: { test_date: D.today(), batch_id: Number(req.query.batch) || '' }, error: null });
});

r.post('/tests/new', (req, res) => {
  const t = {
    batch_id: Number(req.body.batch_id),
    name: String(req.body.name || '').trim(),
    subject: String(req.body.subject || '').trim(),
    test_date: req.body.test_date,
    max_marks: Number(req.body.max_marks),
  };
  let error = null;
  if (!auth.canUseBatch(req.user, t.batch_id)) error = 'Choose one of your batches.';
  else if (!t.name) error = 'Test name is required.';
  else if (!t.subject) error = 'Subject is required.';
  else if (!D.isValidDate(t.test_date)) error = 'Test date is not valid.';
  else if (!(t.max_marks > 0 && t.max_marks <= 1000)) error = 'Maximum marks must be between 1 and 1000.';
  if (error) return res.status(400).render('tests/form', { title: 'New test', batches: myBatches(req.user), t, error });
  const id = db.prepare(`INSERT INTO tests (batch_id, name, subject, test_date, max_marks, created_by)
    VALUES (@batch_id, @name, @subject, @test_date, @max_marks, @created_by)`).run({ ...t, created_by: req.user.id }).lastInsertRowid;
  res.redirect('/tests/' + id);
});

r.get('/tests/:id(\\d+)', (req, res) => {
  const t = loadTest(req);
  if (!t) return res.status(404).render('error', { title: 'Not found', message: 'Test not found.' });
  const students = db.prepare(`SELECT s.id, s.name, s.roll_no, m.score, m.absent FROM students s
    LEFT JOIN marks m ON m.student_id = s.id AND m.test_id = ?
    WHERE s.batch_id = ? AND (s.active = 1 OR m.test_id IS NOT NULL) ORDER BY s.roll_no, s.name`).all(t.id, t.batch_id);
  const scored = students.filter(s => !s.absent && s.score != null);
  const stats = scored.length ? {
    avg: scored.reduce((a, s) => a + s.score, 0) / scored.length,
    high: Math.max(...scored.map(s => s.score)),
    low: Math.min(...scored.map(s => s.score)),
  } : null;
  res.render('tests/marks', { title: t.name, t, students, stats });
});

r.post('/tests/:id(\\d+)/marks', (req, res) => {
  const t = loadTest(req);
  if (!t) return res.status(404).render('error', { title: 'Not found', message: 'Test not found.' });
  const students = db.prepare('SELECT id FROM students WHERE batch_id = ?').all(t.batch_id);
  const up = db.prepare(`INSERT INTO marks (test_id, student_id, score, absent) VALUES (?, ?, ?, ?)
    ON CONFLICT(test_id, student_id) DO UPDATE SET score = excluded.score, absent = excluded.absent`);
  const del = db.prepare('DELETE FROM marks WHERE test_id = ? AND student_id = ?');
  const absent = new Set([].concat(req.body.absent || []).map(Number));
  let bad = 0;
  db.transaction(() => {
    for (const s of students) {
      const raw = req.body['score_' + s.id];
      if (raw === undefined) continue;
      if (absent.has(s.id)) { up.run(t.id, s.id, null, 1); continue; }
      if (String(raw).trim() === '') { del.run(t.id, s.id); continue; }
      const v = Number(raw);
      if (!Number.isFinite(v) || v < 0 || v > t.max_marks) { bad++; continue; }
      up.run(t.id, s.id, v, 0);
    }
  })();
  req.session.flash = bad
    ? { type: 'err', text: `Saved, but ${bad} mark(s) were skipped because they were not between 0 and ${t.max_marks}.` }
    : { type: 'ok', text: 'Marks saved.' };
  res.redirect('/tests/' + t.id);
});

r.post('/tests/:id(\\d+)/delete', (req, res) => {
  const t = loadTest(req);
  if (!t) return res.redirect('/tests');
  if (req.user.role !== 'admin' && t.created_by !== req.user.id) {
    req.session.flash = { type: 'err', text: 'Only the admin or the teacher who created this test can delete it.' };
    return res.redirect('/tests/' + t.id);
  }
  db.prepare('DELETE FROM tests WHERE id = ?').run(t.id);
  req.session.flash = { type: 'ok', text: 'Test deleted.' };
  res.redirect('/tests');
});

module.exports = r;
