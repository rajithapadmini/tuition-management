const express = require('express');
const { db, getSettings } = require('../db');
const fees = require('../fees');
const pdf = require('../pdf');
const D = require('../dates');
const { attendanceSummary, marksFor } = require('../student-data');

const r = express.Router();

// Student (and parent) home: fees, receipts, attendance, marks.
r.get('/me', (req, res) => {
  if (req.user.role !== 'student') return res.redirect('/');
  fees.ensureDues();
  const s = db.prepare(`SELECT s.*, b.class, b.division FROM students s JOIN batches b ON b.id = s.batch_id WHERE s.id = ?`).get(req.user.student_id);
  if (!s) return res.render('error', { title: 'Profile missing', message: 'Your student profile was not found. Please contact the office.' });
  const ledger = fees.ledger(s.id);
  const payments = db.prepare('SELECT * FROM payments WHERE student_id = ? AND voided = 0 ORDER BY paid_on DESC, id DESC').all(s.id);
  const recentAtt = db.prepare('SELECT date, status FROM attendance WHERE student_id = ? ORDER BY date DESC LIMIT 30').all(s.id);
  const marks = marksFor(s.id);
  // Batch average per test, so students can compare.
  const avg = db.prepare(`SELECT test_id, AVG(score) a FROM marks WHERE absent = 0 AND score IS NOT NULL GROUP BY test_id`).all()
    .reduce((m, x) => ((m[x.test_id] = x.a), m), {});
  res.render('me', {
    title: 'My progress', s, ledger, payments, recentAtt,
    att: attendanceSummary(s.id), att30: attendanceSummary(s.id, D.addDays(D.today(), -29)),
    marks: marks.map(m => ({ ...m, classAvgPct: avg[m.id] != null ? Math.round((avg[m.id] / m.max_marks) * 1000) / 10 : null })),
  });
});

function loadReceipt(req) {
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id);
  if (!p) return null;
  if (req.user.role === 'student' && (req.user.student_id !== p.student_id || p.voided)) return null;
  if (req.user.role === 'teacher') return null;
  const s = db.prepare('SELECT s.*, b.class, b.division FROM students s JOIN batches b ON b.id = s.batch_id WHERE s.id = ?').get(p.student_id);
  const by = p.collected_by ? db.prepare('SELECT name FROM users WHERE id = ?').get(p.collected_by) : null;
  return { p, s, collectedBy: by && by.name };
}

r.get('/receipts/:id(\\d+)', (req, res) => {
  const data = loadReceipt(req);
  if (!data) return res.status(404).render('error', { title: 'Not found', message: 'Receipt not found.' });
  res.render('fees/receipt', { title: 'Receipt ' + data.p.receipt_no, ...data, isNew: req.query.new === '1', words: pdf.inWords(data.p.amount) });
});

r.get('/receipts/:id(\\d+)/pdf', (req, res) => {
  const data = loadReceipt(req);
  if (!data) return res.status(404).render('error', { title: 'Not found', message: 'Receipt not found.' });
  pdf.receipt(res, { ...data, settings: getSettings() });
});

module.exports = r;
