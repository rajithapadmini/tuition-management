require('./src/env');
const path = require('path');
const express = require('express');
const { db, getSettings } = require('./src/db');
const auth = require('./src/auth');
const fees = require('./src/fees');
const D = require('./src/dates');

const app = express();
const PORT = Number(process.env.PORT) || 3600;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
if (process.env.TRUST_PROXY !== 'false') app.set('trust proxy', 1);
app.disable('x-powered-by');

// Basic security headers (kept tiny instead of pulling in helmet).
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'",
  });
  next();
});

app.use('/static', express.static(path.join(__dirname, 'public'), { maxAge: '7d' }));
app.get('/static/chart.js', (req, res) => res.sendFile(path.join(__dirname, 'node_modules', 'chart.js', 'dist', 'chart.umd.min.js'), { maxAge: '7d' }));
app.get('/manifest.webmanifest', (req, res) => res.sendFile(path.join(__dirname, 'public', 'manifest.webmanifest')));
app.get('/sw.js', (req, res) => res.sendFile(path.join(__dirname, 'public', 'sw.js')));

app.use(express.urlencoded({ extended: false, limit: '200kb' }));
app.use(express.json({ limit: '200kb' }));
app.use(auth.sessionMiddleware());
app.use(auth.loadUser);
// View helpers
app.use((req, res, next) => {
  res.locals.settings = getSettings();
  res.locals.path = req.path;
  res.locals.inr = n => '₹' + Math.round(Number(n) || 0).toLocaleString('en-IN');
  res.locals.niceDate = D.niceDate;
  res.locals.periodLabel = D.periodLabel;
  res.locals.today = D.today();
  res.locals.icon = require('./src/icons').icon;
  res.locals.query = req.query;
  res.locals.flash = req.session.flash || null;
  delete req.session.flash;
  next();
});

app.use(auth.csrf);


app.use(require('./src/routes/auth'));
app.use(auth.requireLogin);
app.get('/', (req, res) => {
  if (req.user.role === 'admin') return res.redirect('/dashboard');
  if (req.user.role === 'teacher') return res.redirect('/attendance');
  return res.redirect('/me');
});
app.get('/more', (req, res) => res.render('more', { title: 'More' }));
app.use(require('./src/routes/me'));
app.use(require('./src/routes/attendance'));
app.use(require('./src/routes/tests'));
app.use(auth.requireRole('admin'));
app.use(require('./src/routes/dashboard'));
app.use(require('./src/routes/students'));
app.use(require('./src/routes/fees'));
app.use(require('./src/routes/reports'));
app.use(require('./src/routes/admin'));

app.use((req, res) => res.status(404).render('error', { title: 'Not found', message: 'That page does not exist.' }));
app.use((err, req, res, next) => {
  console.error(err);
  // Make sure the error page can render even if the failure happened early.
  Object.assign(res.locals, {
    settings: res.locals.settings || getSettings(), user: res.locals.user || null, csrf: res.locals.csrf || '',
    flash: null, path: req.path, icon: require('./src/icons').icon,
  });
  res.status(500).render('error', { title: 'Something went wrong', message: 'An unexpected error occurred. Please try again.' });
});

// First run: create an admin account if none exists.
if (!db.prepare("SELECT 1 FROM users WHERE role = 'admin'").get()) {
  const pw = process.env.ADMIN_PASSWORD || (process.env.NODE_ENV === 'production' ? null : 'admin123');
  if (!pw) throw new Error('ADMIN_PASSWORD is required when initializing the production database.');
  db.prepare("INSERT INTO users (username, password_hash, name, role, must_change_pw) VALUES ('admin', ?, 'Administrator', 'admin', 1)")
    .run(auth.hash(pw));
  console.log('Created admin user "admin". You will be asked to change the password on first login.');
}

// Create monthly dues now and every hour (picks up the new month automatically).
fees.ensureDues();
setInterval(() => fees.ensureDues(), 3600e3).unref();

if (require.main === module) {
  app.listen(PORT, process.env.HOST || '127.0.0.1', () => {
    console.log(`Tuition app running on http://localhost:${PORT}`);
  });
}

module.exports = app;
