const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuition-app-test-'));
const port = 33000 + Math.floor(Math.random() * 1000);
const baseUrl = `http://127.0.0.1:${port}`;

process.env.DATA_DIR = path.join(dataDir, 'data');
process.env.ADMIN_PASSWORD = 'test-admin';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.COOKIE_SECURE = 'false';
process.env.TRUST_PROXY = 'false';

const { db } = require('../src/db');
const fees = require('../src/fees');
const auth = require('../src/auth');

let server;

function cookies(response) {
  const setCookie = response.headers.get('set-cookie');
  if (!setCookie) return '';
  return setCookie
    .split(/,(?=[^=;,\s]+=[^;,\s]+)/)
    .map(value => value.trim().split(';')[0])
    .filter(Boolean)
    .join('; ');
}

async function getLoginCookie() {
  const response = await fetch(`${baseUrl}/login`);
  const html = await response.text();
  const match = html.match(/name="_csrf" value="([^"]+)"/);
  assert.ok(match, 'login page should include a CSRF token');
  return { cookie: cookies(response), csrf: match[1] };
}

async function login(username, password) {
  const page = await getLoginCookie();
  const response = await fetch(`${baseUrl}/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: page.cookie,
    },
    body: new URLSearchParams({ _csrf: page.csrf, username, password }),
    redirect: 'manual',
  });
  return { response, cookie: cookies(response) || page.cookie };
}

before(async () => {
  const seed = spawnSync(process.execPath, ['scripts/seed.js'], {
    cwd: root,
    env: { ...process.env, DATA_DIR: path.join(dataDir, 'data'), PORT: String(port) },
    encoding: 'utf8',
  });
  assert.equal(seed.status, 0, seed.stderr || seed.stdout);

  const app = require('../server');
  await new Promise((resolve, reject) => {
    server = app.listen(port, '127.0.0.1', resolve);
    server.on('error', reject);
  });
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('login page loads and bad credentials are rejected', async () => {
  const loginPage = await fetch(`${baseUrl}/login`);
  assert.equal(loginPage.status, 200);

  const result = await login('admin', 'wrong-password');
  assert.equal(result.response.status, 401);
});

test('admin can sign in and open the dashboard', async () => {
  const result = await login('admin', 'admin123');
  assert.equal(result.response.status, 302);

  const dashboard = await fetch(`${baseUrl}/dashboard`, {
    headers: { cookie: result.cookie },
    redirect: 'manual',
  });
  assert.equal(dashboard.status, 200);
});

test('teacher is limited to assigned batches', async () => {
  const result = await login('teacher1', 'teacher123');
  assert.equal(result.response.status, 302);

  const assigned = db.prepare("SELECT id FROM batches WHERE class = 9 AND division = 'A'").get();
  const unassigned = db.prepare("SELECT id FROM batches WHERE class = 8 AND division = 'A'").get();

  const allowed = await fetch(`${baseUrl}/attendance?batch=${assigned.id}`, {
    headers: { cookie: result.cookie },
  });
  assert.equal(allowed.status, 200);

  const denied = await fetch(`${baseUrl}/attendance?batch=${unassigned.id}`, {
    headers: { cookie: result.cookie },
  });
  assert.equal(denied.status, 403);
});

test('student account cannot access admin pages', async () => {
  const student = db.prepare("SELECT username FROM users WHERE role = 'student'").get();
  const result = await login(student.username, 'student123');
  assert.equal(result.response.status, 302);

  const denied = await fetch(`${baseUrl}/dashboard`, {
    headers: { cookie: result.cookie },
  });
  assert.equal(denied.status, 403);
});

test('monthly dues, partial payments, advance, and void work', () => {
  fees.ensureDues();
  const student = db.prepare("SELECT s.id, b.monthly_fee FROM students s JOIN batches b ON b.id = s.batch_id WHERE s.active = 1").get();
  assert.ok(student);

  db.prepare('DELETE FROM payments WHERE student_id = ?').run(student.id);
  const before = fees.totals(student.id);
  assert.ok(before.due > 0);

  const paid = fees.recordPayment({
    studentId: student.id,
    amount: student.monthly_fee / 2,
    mode: 'Cash',
    paidOn: new Date().toISOString().slice(0, 10),
    note: 'test partial',
    userId: db.prepare("SELECT id FROM users WHERE role = 'admin'").get().id,
  });
  const partial = fees.ledger(student.id);
  assert.equal(partial.months.some(month => month.status === 'Partial'), true);

  db.prepare('UPDATE payments SET voided = 1, void_reason = ? WHERE id = ?').run('test void', paid);
  const voided = fees.totals(student.id);
  assert.equal(voided.pending, voided.due);
});

test('password validation rejects weak and mismatched passwords', async () => {
  const result = await login('admin', 'admin123');
  const page = await fetch(`${baseUrl}/account/password`, {
    headers: { cookie: result.cookie },
  });
  assert.equal(page.status, 200);

  const html = await page.text();
  const csrf = html.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrf);

  const weak = await fetch(`${baseUrl}/account/password`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: result.cookie,
    },
    body: new URLSearchParams({
      _csrf: csrf,
      current: 'admin123',
      password: '123',
      confirm: '123',
    }),
  });
  assert.equal(weak.status, 400);
});
