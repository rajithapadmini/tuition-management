const express = require('express');
const os = require('os');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { db, allBatches, setSetting } = require('../db');
const auth = require('../auth');
const D = require('../dates');

const r = express.Router();
const tempPassword = () => crypto.randomBytes(4).toString('hex').slice(0, 6) + Math.floor(Math.random() * 90 + 10);

// ---- Users (admins & teachers) --------------------------------------------
r.get('/users', (req, res) => {
  const users = db.prepare("SELECT id, username, name, role, active FROM users WHERE role IN ('admin','teacher') ORDER BY role, name").all();
  const tb = db.prepare('SELECT user_id, batch_id FROM teacher_batches').all();
  const labels = allBatches().reduce((m, b) => ((m[b.id] = b.label), m), {});
  users.forEach(u => { u.batches = tb.filter(x => x.user_id === u.id).map(x => labels[x.batch_id]).sort(); });
  const studentLogins = db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'student' AND active = 1").get().n;
  res.render('admin/users', { title: 'Users', users, studentLogins });
});

r.get('/users/new', (req, res) => {
  res.render('admin/user-form', { title: 'Add user', u: { role: 'teacher', batchIds: [] }, batches: allBatches(), error: null, isNew: true });
});

function readUser(body) {
  return {
    name: String(body.name || '').trim(),
    username: String(body.username || '').trim().toLowerCase(),
    role: body.role === 'admin' ? 'admin' : 'teacher',
    batchIds: [].concat(body.batches || []).map(Number).filter(Boolean),
  };
}
function setBatches(userId, ids) {
  db.prepare('DELETE FROM teacher_batches WHERE user_id = ?').run(userId);
  const ins = db.prepare('INSERT OR IGNORE INTO teacher_batches (user_id, batch_id) VALUES (?, ?)');
  ids.forEach(b => ins.run(userId, b));
}

r.post('/users/new', (req, res) => {
  const u = readUser(req.body);
  let error = null;
  if (!u.name) error = 'Name is required.';
  else if (!/^[a-z0-9._-]{3,30}$/.test(u.username)) error = 'Username must be 3–30 letters, numbers, dots, dashes or underscores.';
  else if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(u.username)) error = 'That username is taken.';
  if (error) return res.status(400).render('admin/user-form', { title: 'Add user', u, batches: allBatches(), error, isNew: true });
  const pw = tempPassword();
  db.transaction(() => {
    const id = db.prepare('INSERT INTO users (username, password_hash, name, role, must_change_pw) VALUES (?, ?, ?, ?, 1)')
      .run(u.username, auth.hash(pw), u.name, u.role).lastInsertRowid;
    if (u.role === 'teacher') setBatches(id, u.batchIds);
  })();
  req.session.flash = { type: 'ok', text: `User created. Login: ${u.username} / temporary password: ${pw}` };
  res.redirect('/users');
});

r.get('/users/:id(\\d+)', (req, res) => {
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND role IN ('admin','teacher')").get(req.params.id);
  if (!u) return res.redirect('/users');
  u.batchIds = db.prepare('SELECT batch_id FROM teacher_batches WHERE user_id = ?').all(u.id).map(x => x.batch_id);
  res.render('admin/user-form', { title: 'Edit user', u, batches: allBatches(), error: null, isNew: false });
});

r.post('/users/:id(\\d+)', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM users WHERE id = ? AND role IN ('admin','teacher')").get(id);
  if (!existing) return res.redirect('/users');
  const action = req.body.action;
  const adminCount = db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin' AND active = 1").get().n;

  if (action === 'reset') {
    const pw = tempPassword();
    db.prepare('UPDATE users SET password_hash = ?, must_change_pw = 1 WHERE id = ?').run(auth.hash(pw), id);
    req.session.flash = { type: 'ok', text: `New temporary password for ${existing.username}: ${pw}` };
    return res.redirect('/users/' + id);
  }
  if (action === 'toggle') {
    if (existing.active && existing.role === 'admin' && adminCount <= 1) {
      req.session.flash = { type: 'err', text: 'You cannot disable the last admin.' };
    } else if (existing.id === req.user.id) {
      req.session.flash = { type: 'err', text: 'You cannot disable your own account.' };
    } else {
      // Disabled users are signed out on their next request (loadUser checks active).
      db.prepare('UPDATE users SET active = 1 - active WHERE id = ?').run(id);
      req.session.flash = { type: 'ok', text: existing.active ? 'User disabled.' : 'User enabled.' };
    }
    return res.redirect('/users');
  }
  const u = readUser(req.body);
  if (!u.name) {
    return res.status(400).render('admin/user-form', { title: 'Edit user', u: { ...existing, ...u, id }, batches: allBatches(), error: 'Name is required.', isNew: false });
  }
  if (existing.role === 'admin' && u.role !== 'admin' && adminCount <= 1) {
    return res.status(400).render('admin/user-form', { title: 'Edit user', u: { ...existing, ...u, id }, batches: allBatches(), error: 'You cannot remove the last admin.', isNew: false });
  }
  db.transaction(() => {
    db.prepare('UPDATE users SET name = ?, role = ? WHERE id = ?').run(u.name, u.role, id);
    setBatches(id, u.role === 'teacher' ? u.batchIds : []);
  })();
  req.session.flash = { type: 'ok', text: 'User updated.' };
  res.redirect('/users');
});

// ---- Batches & fees -------------------------------------------------------
r.get('/batches', (req, res) => {
  const counts = db.prepare('SELECT batch_id, COUNT(*) n FROM students WHERE active = 1 GROUP BY batch_id').all()
    .reduce((m, x) => ((m[x.batch_id] = x.n), m), {});
  res.render('admin/batches', { title: 'Classes & fees', batches: allBatches().map(b => ({ ...b, count: counts[b.id] || 0 })) });
});

r.post('/batches', (req, res) => {
  const up = db.prepare('UPDATE batches SET monthly_fee = ? WHERE id = ?');
  let bad = false;
  db.transaction(() => {
    for (const b of allBatches()) {
      const v = Math.round(Number(req.body['fee_' + b.id]));
      if (Number.isFinite(v) && v >= 0 && v <= 1000000) up.run(v, b.id); else bad = true;
    }
  })();
  req.session.flash = bad
    ? { type: 'err', text: 'Some fees were not valid numbers and were left unchanged.' }
    : { type: 'ok', text: 'Fees updated. New amounts apply from the next monthly due onwards.' };
  res.redirect('/batches');
});

// ---- Settings -------------------------------------------------------------
r.get('/settings', (req, res) => res.render('admin/settings', { title: 'Settings' }));

r.post('/settings', (req, res) => {
  for (const k of ['center_name', 'center_address', 'center_phone', 'receipt_prefix']) {
    let v = String(req.body[k] || '').trim().slice(0, 200);
    if (k === 'receipt_prefix') v = v.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8) || 'RCT';
    setSetting(k, v);
  }
  req.session.flash = { type: 'ok', text: 'Settings saved.' };
  res.redirect('/settings');
});

// Download a consistent copy of the database.
r.get('/settings/backup', async (req, res, next) => {
  const tmp = path.join(os.tmpdir(), `tuition-backup-${Date.now()}.db`);
  try {
    await db.backup(tmp);
    res.download(tmp, `tuition-backup-${D.today()}.db`, () => fs.unlink(tmp, () => {}));
  } catch (e) { next(e); }
});

module.exports = r;
