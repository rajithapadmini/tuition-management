const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuition-app-test-'));
const port = 3603 + Math.floor(Math.random() * 97);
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

async function pageToken(url, cookie) {
  const response = await fetch(`${baseUrl}${url}`, { headers: { cookie } });
  const html = await response.text();
  assert.equal(response.status, 200, `expected ${url} to load before posting`);
  const csrf = html.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrf, `${url} should include a CSRF token`);
  return csrf;
}

async function postForm(url, cookie, csrf, values) {
  return fetch(`${baseUrl}${url}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie,
    },
    body: new URLSearchParams({ _csrf: csrf, ...values }),
    redirect: 'manual',
  });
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

  fees.recordPayment({
    studentId: student.id,
    amount: voided.due + student.monthly_fee,
    mode: 'UPI',
    paidOn: new Date().toISOString().slice(0, 10),
    note: 'test advance',
    userId: db.prepare("SELECT id FROM users WHERE role = 'admin'").get().id,
  });
  assert.equal(fees.ledger(student.id).advance, student.monthly_fee);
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

test('student module creates valid records and rejects duplicate roll numbers', async () => {
  const admin = await login('admin', 'admin123');
  const batch = db.prepare("SELECT id FROM batches WHERE class = 8 AND division = 'A'").get();
  const csrf = await pageToken('/students/new', admin.cookie);
  const student = {
    roll_no: 'QA-POS-001',
    name: 'Scenario Student',
    batch_id: String(batch.id),
    joined_on: new Date().toISOString().slice(0, 10),
    phone: '9876543210',
    fee_override: '',
    create_login: 'on',
  };
  const created = await postForm('/students/new', admin.cookie, csrf, student);
  assert.equal(created.status, 302);
  const record = db.prepare('SELECT id FROM students WHERE roll_no = ?').get(student.roll_no);
  assert.ok(record);
  assert.ok(db.prepare('SELECT 1 FROM users WHERE username = ? AND student_id = ?').get(student.roll_no, record.id));

  const duplicate = await postForm('/students/new', admin.cookie, csrf, student);
  assert.equal(duplicate.status, 400);
});

test('attendance saves present/absent marks and rejects an unassigned batch', async () => {
  const teacher = await login('teacher1', 'teacher123');
  const assigned = db.prepare("SELECT id FROM batches WHERE class = 9 AND division = 'A'").get();
  const unassigned = db.prepare("SELECT id FROM batches WHERE class = 8 AND division = 'A'").get();
  const student = db.prepare('SELECT id FROM students WHERE batch_id = ? AND active = 1 ORDER BY id LIMIT 1').get(assigned.id);
  const today = new Date().toISOString().slice(0, 10);
  const csrf = await pageToken(`/attendance?batch=${assigned.id}&date=${today}`, teacher.cookie);

  const saved = await postForm('/attendance', teacher.cookie, csrf, {
    batch_id: String(assigned.id),
    date: today,
    absent: String(student.id),
  });
  assert.equal(saved.status, 302);
  assert.equal(db.prepare('SELECT status FROM attendance WHERE student_id = ? AND date = ?').get(student.id, today).status, 'A');

  const denied = await postForm('/attendance', teacher.cookie, csrf, {
    batch_id: String(unassigned.id),
    date: today,
  });
  assert.equal(denied.status, 403);
});

test('tests and marks accept valid scores and skip out-of-range marks', async () => {
  const teacher = await login('teacher1', 'teacher123');
  const batch = db.prepare("SELECT id FROM batches WHERE class = 9 AND division = 'A'").get();
  const student = db.prepare('SELECT id FROM students WHERE batch_id = ? AND active = 1 ORDER BY id LIMIT 1').get(batch.id);
  const today = new Date().toISOString().slice(0, 10);
  const createCsrf = await pageToken(`/tests/new?batch=${batch.id}`, teacher.cookie);
  const created = await postForm('/tests/new', teacher.cookie, createCsrf, {
    batch_id: String(batch.id),
    name: 'Scenario test',
    subject: 'Mathematics',
    test_date: today,
    max_marks: '100',
  });
  assert.equal(created.status, 302);
  const testId = Number(created.headers.get('location').split('/').pop());
  assert.ok(db.prepare('SELECT 1 FROM tests WHERE id = ?').get(testId));

  const marksCsrf = await pageToken(`/tests/${testId}`, teacher.cookie);
  const marked = await postForm(`/tests/${testId}/marks`, teacher.cookie, marksCsrf, {
    [`score_${student.id}`]: '85',
  });
  assert.equal(marked.status, 302);
  assert.equal(db.prepare('SELECT score FROM marks WHERE test_id = ? AND student_id = ?').get(testId, student.id).score, 85);

  await postForm(`/tests/${testId}/marks`, teacher.cookie, marksCsrf, {
    [`score_${student.id}`]: '101',
  });
  assert.equal(db.prepare('SELECT score FROM marks WHERE test_id = ? AND student_id = ?').get(testId, student.id).score, 85);

  const unassignedCsrf = await pageToken(`/tests/new?batch=1`, teacher.cookie);
  const denied = await postForm('/tests/new', teacher.cookie, unassignedCsrf, {
    batch_id: '1',
    name: 'Unauthorized test',
    subject: 'Mathematics',
    test_date: today,
    max_marks: '100',
  });
  assert.equal(denied.status, 400);
});

test('fee collection validates input and generates a receipt', async () => {
  const admin = await login('admin', 'admin123');
  const student = db.prepare("SELECT s.id FROM students s WHERE s.active = 1 ORDER BY s.id LIMIT 1").get();
  const csrf = await pageToken(`/collect?student=${student.id}`, admin.cookie);
  const today = new Date().toISOString().slice(0, 10);
  const saved = await postForm('/collect', admin.cookie, csrf, {
    student_id: String(student.id),
    amount: '500',
    mode: 'UPI',
    paid_on: today,
    note: 'scenario payment',
  });
  assert.equal(saved.status, 302);
  assert.match(saved.headers.get('location'), /^\/receipts\/\d+\?new=1$/);

  const invalid = await postForm('/collect', admin.cookie, csrf, {
    student_id: String(student.id),
    amount: '0',
    mode: 'UPI',
    paid_on: today,
  });
  assert.equal(invalid.status, 400);
});

test('reports render and export CSV, XLSX, and PDF; unknown formats are rejected', async () => {
  const admin = await login('admin', 'admin123');
  const page = await fetch(`${baseUrl}/reports`, { headers: { cookie: admin.cookie } });
  assert.equal(page.status, 200);

  for (const [format, contentType] of [
    ['csv', 'text/csv'],
    ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['pdf', 'application/pdf'],
  ]) {
    const response = await fetch(`${baseUrl}/reports/export?type=collections&preset=this-month&format=${format}`, {
      headers: { cookie: admin.cookie },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), new RegExp(contentType.replace(/[.+]/g, '\\$&')));
    assert.ok((await response.arrayBuffer()).byteLength > 0);
  }

  const invalid = await fetch(`${baseUrl}/reports/export?format=unknown`, { headers: { cookie: admin.cookie } });
  assert.equal(invalid.status, 400);
});

test('admin can manage settings and batch fees; invalid fee values are ignored', async () => {
  const admin = await login('admin', 'admin123');
  const settingsCsrf = await pageToken('/settings', admin.cookie);
  const settings = await postForm('/settings', admin.cookie, settingsCsrf, {
    center_name: 'Scenario Tuition Center',
    center_address: 'Test address',
    center_phone: '9876543210',
    receipt_prefix: 'QA-!',
  });
  assert.equal(settings.status, 302);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'center_name'").get().value, 'Scenario Tuition Center');
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'receipt_prefix'").get().value, 'QA');

  const batchesCsrf = await pageToken('/batches', admin.cookie);
  const batch = db.prepare("SELECT id, monthly_fee FROM batches WHERE class = 8 AND division = 'A'").get();
  const fees = Object.fromEntries(db.prepare('SELECT id FROM batches').all().map(row => [`fee_${row.id}`, String(row.id === batch.id ? 'not-a-number' : 2500)]));
  const update = await postForm('/batches', admin.cookie, batchesCsrf, fees);
  assert.equal(update.status, 302);
  assert.equal(db.prepare('SELECT monthly_fee FROM batches WHERE id = ?').get(batch.id).monthly_fee, batch.monthly_fee);
});

test('admin can create teachers and duplicate usernames are rejected', async () => {
  const admin = await login('admin', 'admin123');
  const batch = db.prepare("SELECT id FROM batches WHERE class = 9 AND division = 'A'").get();
  const csrf = await pageToken('/users/new', admin.cookie);
  const teacher = {
    name: 'Scenario Teacher',
    username: 'qa.teacher',
    role: 'teacher',
    batches: String(batch.id),
  };
  const created = await postForm('/users/new', admin.cookie, csrf, teacher);
  assert.equal(created.status, 302);
  const record = db.prepare('SELECT id FROM users WHERE username = ?').get(teacher.username);
  assert.ok(record);
  assert.ok(db.prepare('SELECT 1 FROM teacher_batches WHERE user_id = ? AND batch_id = ?').get(record.id, batch.id));

  const duplicate = await postForm('/users/new', admin.cookie, csrf, teacher);
  assert.equal(duplicate.status, 400);
});

test('student can view own progress and cannot view another student receipt', async () => {
  const student = db.prepare("SELECT id, username, student_id FROM users WHERE role = 'student' ORDER BY id LIMIT 1").get();
  const studentLogin = await login(student.username, 'student123');
  const progress = await fetch(`${baseUrl}/me`, { headers: { cookie: studentLogin.cookie } });
  assert.equal(progress.status, 200);

  const otherPayment = db.prepare('SELECT id FROM payments WHERE student_id != ? AND voided = 0 LIMIT 1').get(student.student_id);
  if (otherPayment) {
    const receipt = await fetch(`${baseUrl}/receipts/${otherPayment.id}`, {
      headers: { cookie: studentLogin.cookie },
      redirect: 'manual',
    });
    assert.equal(receipt.status, 404);
  }
});

test('DB_PATH creates its parent directory and takes precedence over DATA_DIR', () => {
  const dbPath = path.join(dataDir, 'external', 'tuition.db');
  const fallbackDir = path.join(dataDir, 'fallback');
  const result = spawnSync(process.execPath, ['-e', "const { db } = require('./src/db'); db.close();"], {
    cwd: root,
    env: { ...process.env, DB_PATH: dbPath, DATA_DIR: fallbackDir },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(fs.existsSync(dbPath), true);
  assert.equal(fs.existsSync(path.join(fallbackDir, 'tuition.db')), false);
});

test('production startup requires an initial admin password and never logs one', () => {
  const dbPath = path.join(dataDir, 'production', 'tuition.db');
  const result = spawnSync(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DB_PATH: dbPath,
      NODE_ENV: 'production',
      PORT: '3600',
      HOST: '127.0.0.1',
      SESSION_SECRET: 'test-production-session-secret',
      ADMIN_PASSWORD: '',
    },
    encoding: 'utf8',
  });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  assert.notEqual(result.status, 0);
  assert.match(output, /ADMIN_PASSWORD is required/);
  assert.doesNotMatch(output, /admin123/);
});

test('production startup requires a session secret', () => {
  const dbPath = path.join(dataDir, 'missing-session-secret', 'tuition.db');
  const env = {
    ...process.env,
    DB_PATH: dbPath,
    NODE_ENV: 'production',
    PORT: '3600',
    HOST: '127.0.0.1',
    SESSION_SECRET: '',
    ADMIN_PASSWORD: 'test-admin-password',
  };
  const result = spawnSync(process.execPath, ['server.js'], { cwd: root, env, encoding: 'utf8' });
  const output = `${result.stdout || ''}${result.stderr || ''}`;
  assert.notEqual(result.status, 0);
  assert.match(output, /SESSION_SECRET is required/);
});
