// Fills the database with demo data so you can try the app.
//   npm run seed            (only if there are no students yet)
//   npm run seed -- --force (DELETES all students, fees, attendance and marks first)
require('../src/env');
const { db, allBatches } = require('../src/db');
const auth = require('../src/auth');
const fees = require('../src/fees');
const D = require('../src/dates');

const force = process.argv.includes('--force');
const count = db.prepare('SELECT COUNT(*) n FROM students').get().n;
if (count && !force) {
  console.log(`There are already ${count} students. Run "npm run seed -- --force" to wipe them and load demo data.`);
  process.exit(0);
}

let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = a => a[Math.floor(rand() * a.length)];

const first = ['Aarav', 'Vivaan', 'Aditya', 'Arjun', 'Sai', 'Reyansh', 'Krishna', 'Ishaan', 'Rohan', 'Kabir', 'Ananya', 'Diya', 'Saanvi', 'Aadhya',
  'Kavya', 'Meera', 'Nandana', 'Gowri', 'Lakshmi', 'Riya', 'Sneha', 'Varun', 'Nikhil', 'Pranav', 'Akhil', 'Devika', 'Anjali', 'Neha', 'Harini', 'Rahul'];
const last = ['Nair', 'Menon', 'Pillai', 'Reddy', 'Sharma', 'Iyer', 'Kumar', 'Rao', 'Gowda', 'Varma', 'Krishnan', 'Shetty', 'Joseph', 'Thomas', 'Das'];
const parentFirst = ['Suresh', 'Ramesh', 'Vinod', 'Prakash', 'Anil', 'Sunitha', 'Latha', 'Deepa', 'Rajesh', 'Mohan', 'Geetha', 'Sanjay'];

const t = D.today();
const cur = D.period(t);
const start = D.addMonths(cur, -5); // ~6 months of history

db.transaction(() => {
  db.exec(`DELETE FROM marks; DELETE FROM tests; DELETE FROM attendance; DELETE FROM payments; DELETE FROM dues;
           DELETE FROM users WHERE role = 'student'; DELETE FROM students;`);
})();

if (!db.prepare("SELECT 1 FROM users WHERE username = 'admin'").get()) {
  db.prepare("INSERT INTO users (username, password_hash, name, role) VALUES ('admin', ?, 'Administrator', 'admin')").run(auth.hash('admin123'));
} else {
  db.prepare("UPDATE users SET password_hash = ?, must_change_pw = 0, active = 1 WHERE username = 'admin'").run(auth.hash('admin123'));
}
db.prepare("DELETE FROM users WHERE username = 'teacher1'").run();
const teacherId = db.prepare("INSERT INTO users (username, password_hash, name, role) VALUES ('teacher1', ?, 'Priya Teacher', 'teacher')")
  .run(auth.hash('teacher123')).lastInsertRowid;

const batches = allBatches();
for (const label of ['9-A', '9-B', '10-A']) {
  db.prepare('INSERT INTO teacher_batches (user_id, batch_id) VALUES (?, ?)').run(teacherId, batches.find(b => b.label === label).id);
}

const insStudent = db.prepare(`INSERT INTO students (roll_no, name, batch_id, parent_name, phone, joined_on) VALUES (?, ?, ?, ?, ?, ?)`);
const students = [];
db.transaction(() => {
  for (const b of batches) {
    const n = 10 + Math.floor(rand() * 6); // 10-15 per class
    for (let i = 1; i <= n; i++) {
      const name = `${pick(first)} ${pick(last)}`;
      const roll = `${b.class}${b.division}${String(i).padStart(2, '0')}`;
      const late = rand() < 0.15;
      const joined = late ? D.addDays(D.monthStart(D.addMonths(start, 1 + Math.floor(rand() * 3))), Math.floor(rand() * 10)) : D.monthStart(start);
      const phone = '9' + String(Math.floor(rand() * 1e9)).padStart(9, '0');
      const id = insStudent.run(roll, name, b.id, `${pick(parentFirst)} ${name.split(' ')[1]}`, phone, joined).lastInsertRowid;
      students.push({ id, batch: b, joined, roll, name });
    }
  }
})();
fees.ensureDues();

// Payments: most students pay monthly, some lag behind, a few pay in advance.
const admin = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
for (const s of students) {
  const type = rand();
  for (let p = D.period(s.joined); p <= cur; p = D.addMonths(p, 1)) {
    const day = 1 + Math.floor(rand() * 12);
    let paidOn = `${p}-${String(day).padStart(2, '0')}`;
    if (paidOn > t) continue; // not yet
    if (paidOn < s.joined) paidOn = s.joined;
    const fee = s.batch.monthly_fee;
    if (type < 0.12 && p >= D.addMonths(cur, -2)) continue;          // defaulters: stopped paying
    if (type < 0.22 && p === cur) continue;                          // haven't paid this month yet
    const amount = type > 0.93 && p === D.addMonths(cur, -1) ? fee * 2 : type > 0.85 && rand() < 0.3 ? fee / 2 : fee;
    fees.recordPayment({ studentId: s.id, amount, mode: rand() < 0.55 ? 'UPI' : 'Cash', paidOn, note: '', userId: admin });
  }
}

// Attendance: Mon–Sat for the last 45 days.
const insAtt = db.prepare('INSERT OR IGNORE INTO attendance (student_id, date, status, marked_by) VALUES (?, ?, ?, ?)');
db.transaction(() => {
  for (let i = 45; i >= 0; i--) {
    const d = D.addDays(t, -i);
    if (new Date(d + 'T00:00:00Z').getUTCDay() === 0) continue;
    if (i === 0) continue; // leave today unmarked so you can try it
    for (const s of students) if (s.joined <= d) insAtt.run(s.id, d, rand() < 0.9 ? 'P' : 'A', teacherId);
  }
})();

// Tests: two per class per month for the last 3 months.
const subjects = ['Maths', 'Science', 'English', 'Social Science'];
const insTest = db.prepare('INSERT INTO tests (batch_id, name, subject, test_date, max_marks, created_by) VALUES (?, ?, ?, ?, ?, ?)');
const insMark = db.prepare('INSERT INTO marks (test_id, student_id, score, absent) VALUES (?, ?, ?, ?)');
db.transaction(() => {
  for (const b of batches) {
    let n = 1;
    for (let m = -2; m <= 0; m++) {
      for (const dd of [8, 22]) {
        const date = `${D.addMonths(cur, m)}-${String(dd).padStart(2, "0")}`;
        if (date >= t) continue;
        const subject = subjects[(n + b.id) % subjects.length];
        const max = rand() < 0.5 ? 50 : 25;
        const testId = insTest.run(b.id, `Unit test ${n++}`, subject, date, max, teacherId).lastInsertRowid;
        for (const s of students.filter(x => x.batch.id === b.id && x.joined <= date)) {
          if (rand() < 0.06) insMark.run(testId, s.id, null, 1);
          else insMark.run(testId, s.id, Math.round(Math.min(max, Math.max(0, max * (0.45 + rand() * 0.55))) * 2) / 2, 0);
        }
      }
    }
  }
})();

// One student login for trying the student view.
const demo = students.find(s => s.batch.label === '9-A');
db.prepare("INSERT INTO users (username, password_hash, name, role, student_id) VALUES (?, ?, ?, 'student', ?)")
  .run(demo.roll, auth.hash('student123'), demo.name, demo.id);

console.log(`Demo data loaded: ${students.length} students in ${batches.length} classes.`);
console.log('Logins:');
console.log('  admin    / admin123    (admin)');
console.log('  teacher1 / teacher123  (teacher for 9-A, 9-B, 10-A)');
console.log(`  ${demo.roll}    / student123  (student ${demo.name})`);
