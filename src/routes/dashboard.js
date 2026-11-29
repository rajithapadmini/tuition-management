const express = require('express');
const { db } = require('../db');
const fees = require('../fees');
const D = require('../dates');

const r = express.Router();

r.get('/dashboard', (req, res) => {
  fees.ensureDues();
  const t = D.today();
  const p = D.period(t);
  const monthFrom = D.monthStart(p);

  const sumPay = (from, to) => db.prepare(`SELECT COALESCE(SUM(amount),0) t, COUNT(*) n FROM payments
    WHERE voided = 0 AND paid_on BETWEEN ? AND ?`).get(from, to);

  const month = sumPay(monthFrom, D.monthEnd(p));
  const expected = db.prepare(`SELECT COALESCE(SUM(d.amount),0) t FROM dues d JOIN students s ON s.id = d.student_id
    WHERE d.period = ? AND s.active = 1`).get(p).t;
  const todayModes = db.prepare(`SELECT mode, COALESCE(SUM(amount),0) t, COUNT(*) n FROM payments
    WHERE voided = 0 AND paid_on = ? GROUP BY mode`).all(t);
  const todayTotal = todayModes.reduce((a, m) => a + m.t, 0);
  const byMode = { Cash: 0, UPI: 0 };
  todayModes.forEach(m => { byMode[m.mode] = m.t; });

  const pending = fees.pendingList();
  const pendingTotal = pending.reduce((a, s) => a + Math.max(0, s.pending), 0);
  const defaulters = pending.filter(s => s.pending > 0);

  // Last 6 months collections chart
  const chart = [];
  for (let i = 5; i >= 0; i--) {
    const mp = D.addMonths(p, -i);
    chart.push({ label: D.periodLabel(mp).slice(0, 3), value: sumPay(D.monthStart(mp), D.monthEnd(mp)).t });
  }

  const att = db.prepare(`SELECT
      SUM(CASE WHEN status='P' THEN 1 ELSE 0 END) present,
      SUM(CASE WHEN status='A' THEN 1 ELSE 0 END) absent
    FROM attendance WHERE date = ?`).get(t);
  const batchesMarked = db.prepare(`SELECT COUNT(DISTINCT s.batch_id) n FROM attendance a JOIN students s ON s.id = a.student_id WHERE a.date = ?`).get(t).n;
  const activeStudents = db.prepare('SELECT COUNT(*) n FROM students WHERE active = 1').get().n;

  const recent = db.prepare(`SELECT p.*, s.name, s.roll_no FROM payments p JOIN students s ON s.id = p.student_id
    WHERE p.voided = 0 ORDER BY p.id DESC LIMIT 6`).all();

  res.render('dashboard', {
    title: 'Dashboard',
    month, expected, todayTotal, byMode, todayCount: todayModes.reduce((a, m) => a + m.n, 0),
    pendingTotal, defaulters: defaulters.slice(0, 8), defaulterCount: defaulters.length,
    chart, att: { present: att.present || 0, absent: att.absent || 0 }, batchesMarked,
    activeStudents, recent, monthLabel: D.periodLabel(p),
  });
});

module.exports = r;
