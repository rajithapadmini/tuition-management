const express = require('express');
const { db, allBatches } = require('../db');
const auth = require('../auth');
const D = require('../dates');

const r = express.Router();
r.use(['/attendance'], auth.requireRole('admin', 'teacher'));

const TEACHER_BACKDATE_DAYS = 7;

function myBatches(user) {
  const all = allBatches();
  return user.role === 'admin' ? all : all.filter(b => user.batchIds.includes(b.id));
}
function dateAllowed(user, date) {
  if (!D.isValidDate(date) || date > D.today()) return false;
  if (user.role === 'teacher' && date < D.addDays(D.today(), -TEACHER_BACKDATE_DAYS)) return false;
  return true;
}

r.get('/attendance', (req, res) => {
  const date = D.isValidDate(req.query.date) ? req.query.date : D.today();
  const batches = myBatches(req.user);
  const batchId = Number(req.query.batch) || null;

  if (!batchId) {
    // Overview of all my batches for the date
    const stats = db.prepare(`SELECT s.batch_id, SUM(a.status='P') present, SUM(a.status='A') absent
      FROM attendance a JOIN students s ON s.id = a.student_id WHERE a.date = ? GROUP BY s.batch_id`).all(date)
      .reduce((m, x) => ((m[x.batch_id] = x), m), {});
    const counts = db.prepare('SELECT batch_id, COUNT(*) n FROM students WHERE active = 1 GROUP BY batch_id').all()
      .reduce((m, x) => ((m[x.batch_id] = x.n), m), {});
    return res.render('attendance/overview', {
      title: 'Attendance', date, batches: batches.map(b => ({ ...b, stats: stats[b.id], count: counts[b.id] || 0 })),
      canEdit: dateAllowed(req.user, date),
    });
  }

  if (!auth.canUseBatch(req.user, batchId)) return res.status(403).render('error', { title: 'Not allowed', message: 'This batch is not assigned to you.' });
  const batch = batches.find(b => b.id === batchId);
  const students = db.prepare(`SELECT s.id, s.name, s.roll_no, a.status FROM students s
    LEFT JOIN attendance a ON a.student_id = s.id AND a.date = ?
    WHERE s.batch_id = ? AND s.active = 1 AND s.joined_on <= ? ORDER BY s.roll_no, s.name`).all(date, batchId, date);
  const marked = students.some(s => s.status);
  res.render('attendance/mark', { title: `Attendance ${batch.label}`, date, batch, students, marked, canEdit: dateAllowed(req.user, date), batches });
});

r.post('/attendance', (req, res) => {
  const batchId = Number(req.body.batch_id);
  const date = req.body.date;
  if (!auth.canUseBatch(req.user, batchId)) return res.status(403).render('error', { title: 'Not allowed', message: 'This batch is not assigned to you.' });
  if (!dateAllowed(req.user, date)) {
    req.session.flash = { type: 'err', text: req.user.role === 'teacher' ? `You can only mark attendance for the last ${TEACHER_BACKDATE_DAYS} days.` : 'That date is not allowed.' };
    return res.redirect(`/attendance?batch=${batchId}&date=${date}`);
  }
  const absent = new Set([].concat(req.body.absent || []).map(Number));
  const students = db.prepare('SELECT id FROM students WHERE batch_id = ? AND active = 1 AND joined_on <= ?').all(batchId, date);
  const up = db.prepare(`INSERT INTO attendance (student_id, date, status, marked_by) VALUES (?, ?, ?, ?)
    ON CONFLICT(student_id, date) DO UPDATE SET status = excluded.status, marked_by = excluded.marked_by, marked_at = datetime('now')`);
  db.transaction(() => {
    for (const s of students) up.run(s.id, date, absent.has(s.id) ? 'A' : 'P', req.user.id);
  })();
  const nAbs = students.filter(s => absent.has(s.id)).length;
  req.session.flash = { type: 'ok', text: `Attendance saved: ${students.length - nAbs} present, ${nAbs} absent.` };
  res.redirect(`/attendance?date=${date}`);
});

module.exports = r;
