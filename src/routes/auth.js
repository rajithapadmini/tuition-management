const express = require('express');
const { db } = require('../db');
const auth = require('../auth');

const r = express.Router();

r.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('login', { title: 'Sign in', error: null, username: '' });
});

r.post('/login', (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const key = `${req.ip}|${username.toLowerCase()}`;
  if (auth.throttled(key)) {
    return res.status(429).render('login', { title: 'Sign in', error: 'Too many attempts. Please wait 5 minutes and try again.', username });
  }
  const u = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(username);
  if (!u || !auth.verify(password, u.password_hash)) {
    auth.failed(key);
    return res.status(401).render('login', { title: 'Sign in', error: 'Wrong username or password.', username });
  }
  auth.cleared(key);
  const next = typeof req.query.next === 'string' && req.query.next.startsWith('/') && !req.query.next.startsWith('//') ? req.query.next : '/';
  req.session.regenerate(err => {
    if (err) return res.redirect('/login');
    req.session.userId = u.id;
    res.redirect(next);
  });
});

r.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

r.get('/account/password', auth.requireLogin, (req, res) => {
  res.render('password', { title: 'Change password', error: null });
});

r.post('/account/password', auth.requireLogin, (req, res) => {
  const { current, password, confirm } = req.body;
  const u = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  const fail = error => res.status(400).render('password', { title: 'Change password', error });
  if (!auth.verify(String(current || ''), u.password_hash)) return fail('Current password is wrong.');
  if (!password || password.length < 6) return fail('New password must be at least 6 characters.');
  if (password !== confirm) return fail('The two new passwords do not match.');
  if (password === current) return fail('Choose a password different from the current one.');
  db.prepare('UPDATE users SET password_hash = ?, must_change_pw = 0 WHERE id = ?').run(auth.hash(password), req.user.id);
  req.session.flash = { type: 'ok', text: 'Password changed.' };
  res.redirect('/');
});

module.exports = r;
