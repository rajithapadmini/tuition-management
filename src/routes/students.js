const express = require('express');
const crypto = require('crypto');
const { db, allBatches } = require('../db');
const auth = require('../auth');
const fees = require('../fees');
const D = require('../dates');
const { attendanceSummary, marksFor } = require('../student-data');

const r = express.Router();

const tempPassword = () => crypto.randomBytes(4).toString('hex').slice(0, 6) + Math.floor(Math.random() * 90 + 10);

function readForm(body) {
  return {
    roll_no: String(body.roll_no || '').trim(),
    name: String(body.name || '').trim(),
    batch_id: Number(body.batch_id),
    parent_name: String(body.parent_name || '').trim(),
    phone: String(body.phone || '').replace(/[^\d+]/g, ''),
    joined_on: String(body.joined_on || ''),
    fee_override: body.fee_override === '' || body.fee_override == null ? null : Math.round(Number(body.fee_override)),
    notes: String(body.notes || '').trim(),
  };
}
function validate(s, id) {
  if (!s.name) return 'Name is required.';
  if (!s.roll_no) return 'Roll number is required.';
  if (!db.prepare('SELECT 1 FROM batches WHERE id = ?').get(s.batch_id)) return 'Choose a class and division.';
  if (!D.isValidDate(s.joined_on)) return 'Joining date is not valid.';
  if (s.fee_override != null && (!Number.isFinite(s.fee_override) || s.fee_override < 0)) return 'Custom fee must be a positive number.';
  const dup = db.prepare('SELECT id FROM students WHERE roll_no = ?').get(s.roll_no);
  if (dup && dup.id !== id) return 'That roll number is already used.';
  const udup = db.prepare('SELECT student_id FROM users WHERE username = ?').get(s.roll_no);
  if (udup && (id == null || udup.student_id !== id)) return 'That roll number is already used as a login name.';
  return null;
}

// ---- List -----------------------------------------------------------------
r.get('/students', (req, res) => {
  fees.ensureDues();
  const batchId = Number(req.query.batch) || null;
  const q = String(req.query.q || '').trim();
  const status = req.query.status || 'active';
  let rows = fees.pendingList({ batchId });
  if (status === 'inactive') {
    rows = db.prepare(`SELECT s.*, b.class, b.division FROM students s JOIN batches b ON b.id = s.batch_id
      WHERE s.active = 0 ${batchId ? 'AND s.batch_id = ?' : ''} ORDER BY s.name`).all(...(batchId ? [batchId] : []))
      .map(x => ({ ...x, batch: `${x.class}-${x.division}`, pending: fees.totals(x.id).pending }));
  }
  if (status === 'due') rows = rows.filter(x => x.pending > 0);
  if (q) {
    const ql = q.toLowerCase();
    rows = rows.filter(x => x.name.toLowerCase().includes(ql) || x.roll_no.toLowerCase().includes(ql) || (x.phone || '').includes(q));
  }
  if (status !== 'due') rows.sort((a, b) => a.class - b.class || a.division.localeCompare(b.division) || a.name.localeCompare(b.name));
  res.render('students/list', { title: 'Students', rows, batches: allBatches(), batchId, q, status });
});

// JSON search for the quick-collect box
r.get('/api/students', (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 1) return res.json([]);
  const like = `%${q}%`;
  const rows = db.prepare(`SELECT s.id, s.name, s.roll_no, b.class, b.division FROM students s JOIN batches b ON b.id = s.batch_id
    WHERE s.active = 1 AND (s.name LIKE ? OR s.roll_no LIKE ? OR s.phone LIKE ?) ORDER BY s.name LIMIT 12`).all(like, like, like);
  res.json(rows.map(s => ({ ...s, batch: `${s.class}-${s.division}`, pending: fees.totals(s.id).pending })));
});

// ---- Create ---------------------------------------------------------------
r.get('/students/new', (req, res) => {
  const batchId = Number(req.query.batch) || '';
  res.render('students/form', {
    title: 'Add student', s: { joined_on: D.today(), batch_id: batchId }, batches: allBatches(), error: null, isNew: true,
  });
});

r.post('/students/new', (req, res) => {
  const s = readForm(req.body);
  const error = validate(s, null);
  if (error) return res.status(400).render('students/form', { title: 'Add student', s, batches: allBatches(), error, isNew: true });
  let pw = null;
  const id = db.transaction(() => {
    const id = db.prepare(`INSERT INTO students (roll_no, name, batch_id, parent_name, phone, joined_on, fee_override, notes)
      VALUES (@roll_no, @name, @batch_id, @parent_name, @phone, @joined_on, @fee_override, @notes)`).run(s).lastInsertRowid;
    if (req.body.create_login) {
      pw = tempPassword();
      db.prepare(`INSERT INTO users (username, password_hash, name, role, student_id, must_change_pw)
        VALUES (?, ?, ?, 'student', ?, 1)`).run(s.roll_no, auth.hash(pw), s.name, id);
    }
    return id;
  })();
  fees.ensureDues();
  req.session.flash = {
    type: 'ok',
    text: pw ? `Student added. Login: ${s.roll_no} / temporary password: ${pw} (they will set their own on first login).` : 'Student added.',
  };
  if (req.body.and_another) return res.redirect('/students/new?batch=' + s.batch_id);
  res.redirect('/students/' + id);
});

// ---- Profile ---------------------------------------------------------------
function loadStudent(id) {
  return db.prepare(`SELECT s.*, b.class, b.division, b.monthly_fee FROM students s JOIN batches b ON b.id = s.batch_id WHERE s.id = ?`).get(id);
}

r.get('/students/:id(\\d+)', (req, res) => {
  fees.ensureDues();
  const s = loadStudent(req.params.id);
  if (!s) return res.status(404).render('error', { title: 'Not found', message: 'Student not found.' });
  const ledger = fees.ledger(s.id);
  const payments = db.prepare('SELECT * FROM payments WHERE student_id = ? ORDER BY paid_on DESC, id DESC').all(s.id);
  const login = db.prepare("SELECT id, username, active FROM users WHERE student_id = ? AND role = 'student'").get(s.id);
  const recentAtt = db.prepare('SELECT date, status FROM attendance WHERE student_id = ? ORDER BY date DESC LIMIT 30').all(s.id);
  res.render('students/profile', {
    title: s.name, s, ledger, payments, login,
    att: attendanceSummary(s.id), att30: attendanceSummary(s.id, D.addDays(D.today(), -29)), recentAtt,
    marks: marksFor(s.id),
  });
});

// ---- Edit -----------------------------------------------------------------
r.get('/students/:id(\\d+)/edit', (req, res) => {
  const s = loadStudent(req.params.id);
  if (!s) return res.redirect('/students');
  res.render('students/form', { title: 'Edit student', s, batches: allBatches(), error: null, isNew: false });
});

r.post('/students/:id(\\d+)/edit', (req, res) => {
  const id = Number(req.params.id);
  const old = loadStudent(id);
  if (!old) return res.redirect('/students');
  const s = { ...readForm(req.body), id };
  const error = validate(s, id);
  if (error) return res.status(400).render('students/form', { title: 'Edit student', s, batches: allBatches(), error, isNew: false });
  db.transaction(() => {
    db.prepare(`UPDATE students SET roll_no=@roll_no, name=@name, batch_id=@batch_id, parent_name=@parent_name, phone=@phone,
      joined_on=@joined_on, fee_override=@fee_override, notes=@notes WHERE id=@id`).run(s);
    db.prepare("UPDATE users SET username = ?, name = ? WHERE student_id = ? AND role = 'student'").run(s.roll_no, s.name, id);
    // If the joining date moved later, drop dues before it that have not been generated by mistake.
    if (s.joined_on > old.joined_on) db.prepare('DELETE FROM dues WHERE student_id = ? AND period < ?').run(id, D.period(s.joined_on));
  })();
  fees.ensureDues();
  req.session.flash = { type: 'ok', text: 'Student updated.' };
  res.redirect('/students/' + id);
});

r.post('/students/:id(\\d+)/status', (req, res) => {
  const id = Number(req.params.id);
  if (req.body.action === 'deactivate') {
    const leftOn = D.isValidDate(req.body.left_on) ? req.body.left_on : D.today();
    db.transaction(() => {
      db.prepare('UPDATE students SET active = 0, left_on = ? WHERE id = ?').run(leftOn, id);
      db.prepare('DELETE FROM dues WHERE student_id = ? AND period > ?').run(id, D.period(leftOn));
      db.prepare("UPDATE users SET active = 0 WHERE student_id = ?").run(id);
    })();
    req.session.flash = { type: 'ok', text: 'Student marked as left. No new monthly fees will be added.' };
  } else {
    db.prepare('UPDATE students SET active = 1, left_on = NULL WHERE id = ?').run(id);
    db.prepare("UPDATE users SET active = 1 WHERE student_id = ?").run(id);
    fees.ensureDues();
    req.session.flash = { type: 'ok', text: 'Student re-activated. Monthly fees for the gap months were added; adjust if needed.' };
  }
  res.redirect('/students/' + id);
});

r.post('/students/:id(\\d+)/login', (req, res) => {
  const id = Number(req.params.id);
  const s = loadStudent(id);
  if (!s) return res.redirect('/students');
  const pw = tempPassword();
  const existing = db.prepare("SELECT id FROM users WHERE student_id = ? AND role = 'student'").get(id);
  if (existing) {
    db.prepare('UPDATE users SET password_hash = ?, must_change_pw = 1, active = 1 WHERE id = ?').run(auth.hash(pw), existing.id);
  } else {
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(s.roll_no)) {
      req.session.flash = { type: 'err', text: 'A user with this roll number as username already exists.' };
      return res.redirect('/students/' + id);
    }
    db.prepare(`INSERT INTO users (username, password_hash, name, role, student_id, must_change_pw) VALUES (?, ?, ?, 'student', ?, 1)`)
      .run(s.roll_no, auth.hash(pw), s.name, id);
  }
  req.session.flash = { type: 'ok', text: `Student login: ${s.roll_no} / temporary password: ${pw}` };
  res.redirect('/students/' + id);
});

module.exports = r;
