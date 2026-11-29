const crypto = require('crypto');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const { db } = require('./db');

// ---- Session store backed by the same SQLite file ------------------------
class SqliteStore extends session.Store {
  constructor() {
    super();
    this.getStmt = db.prepare('SELECT sess FROM sessions WHERE sid = ? AND expires > ?');
    this.setStmt = db.prepare('INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires = excluded.expires');
    this.delStmt = db.prepare('DELETE FROM sessions WHERE sid = ?');
    this.touchStmt = db.prepare('UPDATE sessions SET expires = ? WHERE sid = ?');
    setInterval(() => db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now()), 3600e3).unref();
  }
  expiry(sess) {
    return sess?.cookie?.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 86400e3;
  }
  get(sid, cb) {
    try { const r = this.getStmt.get(sid, Date.now()); cb(null, r ? JSON.parse(r.sess) : null); } catch (e) { cb(e); }
  }
  set(sid, sess, cb) {
    try { this.setStmt.run(sid, JSON.stringify(sess), this.expiry(sess)); cb && cb(null); } catch (e) { cb && cb(e); }
  }
  destroy(sid, cb) {
    try { this.delStmt.run(sid); cb && cb(null); } catch (e) { cb && cb(e); }
  }
  touch(sid, sess, cb) {
    try { this.touchStmt.run(this.expiry(sess), sid); cb && cb(null); } catch (e) { cb && cb(e); }
  }
}

function sessionMiddleware() {
  let secret = process.env.SESSION_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('SESSION_SECRET is required in production.');
    }
    // Persist a generated secret so logins survive restarts.
    const row = db.prepare("SELECT value FROM settings WHERE key = 'session_secret'").get();
    secret = row ? row.value : crypto.randomBytes(32).toString('hex');
    if (!row) db.prepare("INSERT INTO settings (key, value) VALUES ('session_secret', ?)").run(secret);
  }
  return session({
    store: new SqliteStore(),
    secret,
    name: 'tc.sid',
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.COOKIE_SECURE === 'true',
      maxAge: 1000 * 60 * 60 * 24 * 14, // 14 days
    },
  });
}

// ---- Passwords & login throttling ---------------------------------------
const hash = pw => bcrypt.hashSync(pw, 10);
const verify = (pw, h) => bcrypt.compareSync(pw, h);

const attempts = new Map(); // key -> { n, until }
function throttled(key) {
  const a = attempts.get(key);
  return a && a.until > Date.now();
}
function failed(key) {
  const a = attempts.get(key) || { n: 0, until: 0 };
  a.n += 1;
  if (a.n >= 5) { a.until = Date.now() + 5 * 60e3; a.n = 0; }
  attempts.set(key, a);
}
function cleared(key) { attempts.delete(key); }

// ---- Request helpers ----------------------------------------------------
function loadUser(req, res, next) {
  res.locals.user = null;
  if (req.session.userId) {
    const u = db.prepare('SELECT id, username, name, role, student_id, must_change_pw FROM users WHERE id = ? AND active = 1').get(req.session.userId);
    if (u) {
      if (u.role === 'teacher') {
        u.batchIds = db.prepare('SELECT batch_id FROM teacher_batches WHERE user_id = ?').all(u.id).map(r => r.batch_id);
      }
      req.user = u;
      res.locals.user = u;
    } else {
      req.session.userId = null;
    }
  }
  next();
}

function csrf(req, res, next) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf;
  if (req.method === 'POST') {
    const token = req.body?._csrf || req.get('x-csrf-token');
    if (!token || token !== req.session.csrf) {
      return res.status(403).render('error', { title: 'Session expired', message: 'Your form expired. Please go back, refresh the page and try again.' });
    }
  }
  next();
}

function requireLogin(req, res, next) {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  if (req.user.must_change_pw && !req.path.startsWith('/account/password') && req.path !== '/logout') {
    return res.redirect('/account/password');
  }
  next();
}

const requireRole = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return res.status(403).render('error', { title: 'Not allowed', message: 'You do not have access to this page.' });
  }
  next();
};

// Admins see every batch; teachers only their assigned ones.
function canUseBatch(user, batchId) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'teacher') return user.batchIds.includes(Number(batchId));
  return false;
}

module.exports = { sessionMiddleware, hash, verify, throttled, failed, cleared, loadUser, csrf, requireLogin, requireRole, canUseBatch };
