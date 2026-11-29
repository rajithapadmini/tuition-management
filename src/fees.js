const { db, getSettings } = require('./db');
const D = require('./dates');

// ---- Dues generation -----------------------------------------------------
// One due per student per month, from the joining month up to the current
// month (or the month they left). Safe to run any number of times.
function ensureDues() {
  const current = D.period(D.today());
  const students = db.prepare(`
    SELECT s.id, s.joined_on, s.left_on, s.active, s.fee_override, b.monthly_fee
    FROM students s JOIN batches b ON b.id = s.batch_id`).all();
  const ins = db.prepare('INSERT OR IGNORE INTO dues (student_id, period, amount) VALUES (?, ?, ?)');
  let created = 0;
  db.transaction(() => {
    for (const s of students) {
      let last = current;
      if (!s.active) {
        if (!s.left_on) continue;
        last = D.period(s.left_on) < current ? D.period(s.left_on) : current;
      }
      const fee = s.fee_override ?? s.monthly_fee;
      for (let p = D.period(s.joined_on); p <= last; p = D.addMonths(p, 1)) {
        created += ins.run(s.id, p, fee).changes;
      }
    }
  })();
  return created;
}

function studentFee(studentId) {
  const r = db.prepare(`SELECT COALESCE(s.fee_override, b.monthly_fee) fee
    FROM students s JOIN batches b ON b.id = s.batch_id WHERE s.id = ?`).get(studentId);
  return r ? r.fee : 0;
}

function totals(studentId) {
  const due = db.prepare('SELECT COALESCE(SUM(amount),0) t FROM dues WHERE student_id = ?').get(studentId).t;
  const paid = db.prepare('SELECT COALESCE(SUM(amount),0) t FROM payments WHERE student_id = ? AND voided = 0').get(studentId).t;
  return { due, paid, pending: due - paid };
}

// Month-by-month status. Payments clear the oldest dues first.
function ledger(studentId) {
  const dues = db.prepare('SELECT period, amount FROM dues WHERE student_id = ? ORDER BY period').all(studentId);
  const t = totals(studentId);
  let pool = t.paid;
  const months = dues.map(d => {
    const paid = Math.min(pool, d.amount);
    pool -= paid;
    const status = paid >= d.amount ? 'Paid' : paid > 0 ? 'Partial' : 'Due';
    return { period: d.period, label: D.periodLabel(d.period), amount: d.amount, paid, balance: d.amount - paid, status };
  });
  return { months: months.reverse(), ...t, advance: Math.max(0, -t.pending) };
}

// Describe which months a new payment covers, e.g. "Oct 2026 (part), Nov 2026".
function coverage(studentId, amount) {
  const dues = db.prepare('SELECT period, amount FROM dues WHERE student_id = ? ORDER BY period').all(studentId);
  const { paid } = totals(studentId);
  const fee = studentFee(studentId) || 1;
  // Project future months so advance payments are labelled too.
  let next = dues.length ? D.addMonths(dues[dues.length - 1].period, 1) : D.period(D.today());
  const target = paid + amount;
  let sum = dues.reduce((a, d) => a + d.amount, 0);
  const schedule = [...dues];
  while (sum < target && schedule.length < dues.length + 24) {
    schedule.push({ period: next, amount: fee, future: true });
    sum += fee;
    next = D.addMonths(next, 1);
  }
  const parts = [];
  let start = 0;
  for (const d of schedule) {
    const end = start + d.amount;
    const lo = Math.max(start, paid), hi = Math.min(end, target);
    if (hi > lo) {
      const full = lo === start && hi === end;
      parts.push(D.periodLabel(d.period) + (full ? '' : ' (part)') + (d.future ? ' (advance)' : ''));
    }
    start = end;
  }
  return parts.join(', ');
}

function nextReceiptNo(paidOn) {
  const prefix = (getSettings().receipt_prefix || 'RCT').replace(/[^A-Za-z0-9]/g, '') || 'RCT';
  const year = paidOn.slice(0, 4);
  const like = `${prefix}-${year}-%`;
  const row = db.prepare(`SELECT receipt_no FROM payments WHERE receipt_no LIKE ? ORDER BY id DESC LIMIT 1`).get(like);
  const n = row ? Number(row.receipt_no.split('-').pop()) + 1 : 1;
  return `${prefix}-${year}-${String(n).padStart(4, '0')}`;
}

const recordPayment = db.transaction(({ studentId, amount, mode, paidOn, note, userId }) => {
  const months = coverage(studentId, amount);
  const receiptNo = nextReceiptNo(paidOn);
  const before = totals(studentId).pending;
  const info = db.prepare(`INSERT INTO payments
    (receipt_no, student_id, amount, mode, paid_on, note, months_covered, balance_after, collected_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(receiptNo, studentId, amount, mode, paidOn, note || null, months, before - amount, userId);
  return info.lastInsertRowid;
});

// Pending amount for every active student (positive = owes money).
function pendingList({ batchId } = {}) {
  const where = ['s.active = 1'];
  const params = [];
  if (batchId) { where.push('s.batch_id = ?'); params.push(batchId); }
  return db.prepare(`
    SELECT s.id, s.roll_no, s.name, s.phone, s.parent_name, b.class, b.division,
           COALESCE(s.fee_override, b.monthly_fee) fee,
           COALESCE(d.t,0) total_due, COALESCE(p.t,0) total_paid,
           COALESCE(d.t,0) - COALESCE(p.t,0) pending,
           p.last_paid
    FROM students s
    JOIN batches b ON b.id = s.batch_id
    LEFT JOIN (SELECT student_id, SUM(amount) t FROM dues GROUP BY student_id) d ON d.student_id = s.id
    LEFT JOIN (SELECT student_id, SUM(amount) t, MAX(paid_on) last_paid FROM payments WHERE voided = 0 GROUP BY student_id) p ON p.student_id = s.id
    WHERE ${where.join(' AND ')}
    ORDER BY pending DESC, b.class, b.division, s.name`).all(...params)
    .map(r => ({ ...r, batch: `${r.class}-${r.division}`, months_due: r.fee ? Math.ceil(Math.max(0, r.pending) / r.fee) : 0 }));
}

module.exports = { ensureDues, ledger, totals, coverage, recordPayment, pendingList, studentFee };
