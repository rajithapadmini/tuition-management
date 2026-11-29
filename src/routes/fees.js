const express = require('express');
const { db } = require('../db');
const fees = require('../fees');
const D = require('../dates');

const r = express.Router();

r.get('/collect', (req, res) => {
  fees.ensureDues();
  const id = Number(req.query.student) || null;
  let s = null, ledger = null;
  if (id) {
    s = db.prepare(`SELECT s.*, b.class, b.division, COALESCE(s.fee_override, b.monthly_fee) fee
      FROM students s JOIN batches b ON b.id = s.batch_id WHERE s.id = ?`).get(id);
    if (s) ledger = fees.ledger(s.id);
  }
  res.render('fees/collect', { title: 'Collect fee', s, ledger, error: null, form: {} });
});

r.post('/collect', (req, res) => {
  const studentId = Number(req.body.student_id);
  const amount = Math.round(Number(req.body.amount));
  const mode = req.body.mode === 'UPI' ? 'UPI' : req.body.mode === 'Cash' ? 'Cash' : null;
  const paidOn = D.isValidDate(req.body.paid_on) ? req.body.paid_on : null;
  const note = String(req.body.note || '').trim().slice(0, 200);
  const s = db.prepare(`SELECT s.*, b.class, b.division, COALESCE(s.fee_override, b.monthly_fee) fee
    FROM students s JOIN batches b ON b.id = s.batch_id WHERE s.id = ?`).get(studentId);
  let error = null;
  if (!s) error = 'Pick a student first.';
  else if (!Number.isFinite(amount) || amount <= 0) error = 'Enter an amount greater than zero.';
  else if (amount > 1000000) error = 'That amount looks too large.';
  else if (!mode) error = 'Choose Cash or UPI.';
  else if (!paidOn || paidOn > D.today()) error = 'Payment date is not valid.';
  if (error) {
    return res.status(400).render('fees/collect', { title: 'Collect fee', s, ledger: s ? fees.ledger(s.id) : null, error, form: req.body });
  }
  const id = fees.recordPayment({ studentId, amount, mode, paidOn, note, userId: req.user.id });
  res.redirect(`/receipts/${id}?new=1`);
});

r.post('/payments/:id(\\d+)/void', (req, res) => {
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id);
  if (!p) return res.redirect('/dashboard');
  const reason = String(req.body.reason || '').trim().slice(0, 200);
  if (!reason) {
    req.session.flash = { type: 'err', text: 'Please give a reason for cancelling the receipt.' };
    return res.redirect('/receipts/' + p.id);
  }
  db.prepare('UPDATE payments SET voided = 1, void_reason = ? WHERE id = ?').run(reason, p.id);
  req.session.flash = { type: 'ok', text: `Receipt ${p.receipt_no} cancelled. The amount is back in pending dues.` };
  res.redirect('/students/' + p.student_id);
});

module.exports = r;
