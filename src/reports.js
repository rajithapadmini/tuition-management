// Report definitions. Each returns { columns, rows, summary } for a filter.
const { db, allBatches } = require('./db');
const D = require('./dates');

const TYPES = [
  { key: 'collections', label: 'Fee collections', range: true, filters: ['batch', 'mode'] },
  { key: 'daily', label: 'Daily collection totals', range: true, filters: ['batch'] },
  { key: 'pending', label: 'Pending dues', range: true, rangeNote: 'Pending as of the end date', filters: ['batch'] },
  { key: 'batches', label: 'Class-wise summary', range: true, filters: [] },
  { key: 'attendance', label: 'Attendance', range: true, filters: ['batch'] },
  { key: 'marks', label: 'Marks summary', range: true, filters: ['batch'] },
];

const inr = n => '₹' + Math.round(n || 0).toLocaleString('en-IN');
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);

function batchClause(batchId, alias = 's') {
  return batchId ? { sql: ` AND ${alias}.batch_id = ?`, params: [batchId] } : { sql: '', params: [] };
}

const builders = {
  collections({ from, to, batchId, mode }) {
    const b = batchClause(batchId);
    const m = mode === 'Cash' || mode === 'UPI' ? { sql: ' AND p.mode = ?', params: [mode] } : { sql: '', params: [] };
    const rows = db.prepare(`SELECT p.paid_on, p.receipt_no, s.name, s.roll_no, bt.class || '-' || bt.division batch,
        p.months_covered, p.mode, p.amount, u.name collected_by, p.id, s.id student_id
      FROM payments p JOIN students s ON s.id = p.student_id JOIN batches bt ON bt.id = s.batch_id
      LEFT JOIN users u ON u.id = p.collected_by
      WHERE p.voided = 0 AND p.paid_on BETWEEN ? AND ?${b.sql}${m.sql}
      ORDER BY p.paid_on DESC, p.id DESC`).all(from, to, ...b.params, ...m.params);
    const total = rows.reduce((a, r) => a + r.amount, 0);
    const cash = rows.filter(r => r.mode === 'Cash').reduce((a, r) => a + r.amount, 0);
    return {
      columns: [
        { key: 'paid_on', label: 'Date', type: 'date', width: 1.1 },
        { key: 'receipt_no', label: 'Receipt', width: 1.3, link: r => `/receipts/${r.id}` },
        { key: 'name', label: 'Student', width: 1.8, link: r => `/students/${r.student_id}` },
        { key: 'roll_no', label: 'Roll no.', width: 0.9 },
        { key: 'batch', label: 'Class', width: 0.7 },
        { key: 'months_covered', label: 'Fee for', width: 2 },
        { key: 'mode', label: 'Mode', width: 0.7 },
        { key: 'collected_by', label: 'Collected by', width: 1.2 },
        { key: 'amount', label: 'Amount', type: 'money', width: 1 },
      ],
      rows,
      summary: [
        { label: 'Total collected', value: inr(total), raw: total, money: true },
        { label: 'Cash', value: inr(cash), raw: cash, money: true },
        { label: 'UPI', value: inr(total - cash), raw: total - cash, money: true },
        { label: 'Receipts', value: rows.length, raw: rows.length },
      ],
    };
  },

  daily({ from, to, batchId }) {
    const b = batchClause(batchId);
    const data = db.prepare(`SELECT p.paid_on d,
        SUM(CASE WHEN p.mode='Cash' THEN p.amount ELSE 0 END) cash,
        SUM(CASE WHEN p.mode='UPI' THEN p.amount ELSE 0 END) upi,
        SUM(p.amount) total, COUNT(*) n
      FROM payments p JOIN students s ON s.id = p.student_id
      WHERE p.voided = 0 AND p.paid_on BETWEEN ? AND ?${b.sql} GROUP BY p.paid_on`).all(from, to, ...b.params)
      .reduce((m, r) => ((m[r.d] = r), m), {});
    const rows = [];
    for (let d = to; d >= from; d = D.addDays(d, -1)) {
      const r = data[d] || { cash: 0, upi: 0, total: 0, n: 0 };
      rows.push({ date: d, n: r.n, cash: r.cash, upi: r.upi, total: r.total });
      if (rows.length > 400) break;
    }
    const total = rows.reduce((a, r) => a + r.total, 0);
    const days = rows.filter(r => r.total > 0).length;
    return {
      columns: [
        { key: 'date', label: 'Date', type: 'date', width: 1.2 },
        { key: 'n', label: 'Receipts', type: 'number', width: 0.8 },
        { key: 'cash', label: 'Cash', type: 'money', width: 1 },
        { key: 'upi', label: 'UPI', type: 'money', width: 1 },
        { key: 'total', label: 'Total', type: 'money', width: 1 },
      ],
      rows,
      summary: [
        { label: 'Total collected', value: inr(total), raw: total, money: true },
        { label: 'Cash', value: inr(rows.reduce((a, r) => a + r.cash, 0)), raw: rows.reduce((a, r) => a + r.cash, 0), money: true },
        { label: 'UPI', value: inr(rows.reduce((a, r) => a + r.upi, 0)), raw: rows.reduce((a, r) => a + r.upi, 0), money: true },
        { label: 'Days with collections', value: days, raw: days },
      ],
    };
  },

  pending({ to, batchId }) {
    // Pending as of the end date: dues up to that month minus payments up to that date.
    const b = batchClause(batchId);
    const p = D.period(to);
    const rows = db.prepare(`SELECT s.id, s.roll_no, s.name, bt.class || '-' || bt.division batch, s.parent_name, s.phone,
        COALESCE(s.fee_override, bt.monthly_fee) fee,
        COALESCE((SELECT SUM(amount) FROM dues d WHERE d.student_id = s.id AND d.period <= ?),0)
          - COALESCE((SELECT SUM(amount) FROM payments x WHERE x.student_id = s.id AND x.voided = 0 AND x.paid_on <= ?),0) pending,
        (SELECT MAX(paid_on) FROM payments x WHERE x.student_id = s.id AND x.voided = 0 AND x.paid_on <= ?) last_paid
      FROM students s JOIN batches bt ON bt.id = s.batch_id
      WHERE (s.active = 1 OR s.left_on >= ?)${b.sql}
      ORDER BY pending DESC, bt.class, bt.division, s.name`).all(p, to, to, D.monthStart(p), ...b.params)
      .filter(r => r.pending > 0)
      .map(r => ({ ...r, months_due: r.fee ? Math.ceil(r.pending / r.fee) : '' }));
    const total = rows.reduce((a, r) => a + r.pending, 0);
    return {
      columns: [
        { key: 'roll_no', label: 'Roll no.', width: 0.9 },
        { key: 'name', label: 'Student', width: 1.8, link: r => `/students/${r.id}` },
        { key: 'batch', label: 'Class', width: 0.7 },
        { key: 'parent_name', label: 'Parent', width: 1.4 },
        { key: 'phone', label: 'Phone', width: 1.1 },
        { key: 'fee', label: 'Monthly fee', type: 'money', width: 1 },
        { key: 'months_due', label: 'Months', type: 'number', width: 0.7 },
        { key: 'last_paid', label: 'Last paid', type: 'date', width: 1.1 },
        { key: 'pending', label: 'Pending', type: 'money', width: 1 },
      ],
      rows,
      summary: [
        { label: 'Total pending', value: inr(total), raw: total, money: true },
        { label: 'Students with dues', value: rows.length, raw: rows.length },
        { label: 'As of', value: D.niceDate(to), raw: to },
      ],
    };
  },

  batches({ from, to }) {
    const pFrom = D.period(from), pTo = D.period(to);
    const rows = allBatches().map(b => {
      const students = db.prepare('SELECT COUNT(*) n FROM students WHERE batch_id = ? AND active = 1').get(b.id).n;
      const collected = db.prepare(`SELECT COALESCE(SUM(p.amount),0) t FROM payments p JOIN students s ON s.id = p.student_id
        WHERE p.voided = 0 AND s.batch_id = ? AND p.paid_on BETWEEN ? AND ?`).get(b.id, from, to).t;
      const billed = db.prepare(`SELECT COALESCE(SUM(d.amount),0) t FROM dues d JOIN students s ON s.id = d.student_id
        WHERE s.batch_id = ? AND d.period BETWEEN ? AND ?`).get(b.id, pFrom, pTo).t;
      const pending = db.prepare(`SELECT COALESCE(SUM(x.p),0) t FROM (
          SELECT COALESCE((SELECT SUM(amount) FROM dues d WHERE d.student_id = s.id),0)
               - COALESCE((SELECT SUM(amount) FROM payments y WHERE y.student_id = s.id AND y.voided = 0),0) p
          FROM students s WHERE s.batch_id = ? AND s.active = 1) x WHERE x.p > 0`).get(b.id).t;
      const att = db.prepare(`SELECT SUM(a.status='P') pr, COUNT(*) n FROM attendance a JOIN students s ON s.id = a.student_id
        WHERE s.batch_id = ? AND a.date BETWEEN ? AND ?`).get(b.id, from, to);
      return { batch: b.label, students, fee: b.monthly_fee, billed, collected, pending, attendance: pct(att.pr || 0, att.n) };
    });
    const sum = k => rows.reduce((a, r) => a + r[k], 0);
    return {
      columns: [
        { key: 'batch', label: 'Class', width: 0.8 },
        { key: 'students', label: 'Students', type: 'number', width: 0.8 },
        { key: 'fee', label: 'Monthly fee', type: 'money', width: 1 },
        { key: 'billed', label: 'Billed (months in range)', type: 'money', width: 1.4 },
        { key: 'collected', label: 'Collected (in range)', type: 'money', width: 1.3 },
        { key: 'pending', label: 'Pending now', type: 'money', width: 1.1 },
        { key: 'attendance', label: 'Attendance', type: 'pct', width: 0.9 },
      ],
      rows,
      summary: [
        { label: 'Students', value: sum('students'), raw: sum('students') },
        { label: 'Billed', value: inr(sum('billed')), raw: sum('billed'), money: true },
        { label: 'Collected', value: inr(sum('collected')), raw: sum('collected'), money: true },
        { label: 'Pending now', value: inr(sum('pending')), raw: sum('pending'), money: true },
      ],
    };
  },

  attendance({ from, to, batchId }) {
    const b = batchClause(batchId);
    const rows = db.prepare(`SELECT s.id, s.roll_no, s.name, bt.class || '-' || bt.division batch,
        SUM(a.status='P') present, SUM(a.status='A') absent, COUNT(a.date) total
      FROM students s JOIN batches bt ON bt.id = s.batch_id
      LEFT JOIN attendance a ON a.student_id = s.id AND a.date BETWEEN ? AND ?
      WHERE s.active = 1${b.sql}
      GROUP BY s.id ORDER BY bt.class, bt.division, s.roll_no`).all(from, to, ...b.params)
      .map(r => ({ ...r, present: r.present || 0, absent: r.absent || 0, pct: pct(r.present || 0, r.total) }));
    const tp = rows.reduce((a, r) => a + r.present, 0), tt = rows.reduce((a, r) => a + r.total, 0);
    const low = rows.filter(r => r.pct != null && r.pct < 75).length;
    return {
      columns: [
        { key: 'roll_no', label: 'Roll no.', width: 0.9 },
        { key: 'name', label: 'Student', width: 2, link: r => `/students/${r.id}` },
        { key: 'batch', label: 'Class', width: 0.7 },
        { key: 'present', label: 'Present', type: 'number', width: 0.8 },
        { key: 'absent', label: 'Absent', type: 'number', width: 0.8 },
        { key: 'total', label: 'Classes', type: 'number', width: 0.8 },
        { key: 'pct', label: 'Attendance', type: 'pct', width: 0.9 },
      ],
      rows,
      summary: [
        { label: 'Overall attendance', value: tt ? pct(tp, tt) + '%' : '-', raw: tt ? pct(tp, tt) : '' },
        { label: 'Below 75%', value: low, raw: low },
        { label: 'Students', value: rows.length, raw: rows.length },
      ],
    };
  },

  marks({ from, to, batchId }) {
    const b = batchClause(batchId);
    const rows = db.prepare(`SELECT s.id, s.roll_no, s.name, bt.class || '-' || bt.division batch,
        COUNT(CASE WHEN m.absent = 0 AND m.score IS NOT NULL THEN 1 END) taken,
        SUM(m.absent) missed,
        AVG(CASE WHEN m.absent = 0 AND m.score IS NOT NULL THEN m.score * 100.0 / t.max_marks END) avg,
        MAX(CASE WHEN m.absent = 0 AND m.score IS NOT NULL THEN m.score * 100.0 / t.max_marks END) best,
        MIN(CASE WHEN m.absent = 0 AND m.score IS NOT NULL THEN m.score * 100.0 / t.max_marks END) worst
      FROM students s JOIN batches bt ON bt.id = s.batch_id
      LEFT JOIN tests t ON t.batch_id = s.batch_id AND t.test_date BETWEEN ? AND ?
      LEFT JOIN marks m ON m.test_id = t.id AND m.student_id = s.id
      WHERE s.active = 1${b.sql}
      GROUP BY s.id ORDER BY avg DESC NULLS LAST, s.name`).all(from, to, ...b.params)
      .map(r => ({ ...r, missed: r.missed || 0, avg: r.avg == null ? null : Math.round(r.avg * 10) / 10,
        best: r.best == null ? null : Math.round(r.best * 10) / 10, worst: r.worst == null ? null : Math.round(r.worst * 10) / 10 }));
    const tests = db.prepare(`SELECT COUNT(*) n FROM tests t WHERE t.test_date BETWEEN ? AND ?${batchId ? ' AND t.batch_id = ?' : ''}`)
      .get(from, to, ...(batchId ? [batchId] : [])).n;
    const withAvg = rows.filter(r => r.avg != null);
    const overall = withAvg.length ? Math.round((withAvg.reduce((a, r) => a + r.avg, 0) / withAvg.length) * 10) / 10 : null;
    return {
      columns: [
        { key: 'roll_no', label: 'Roll no.', width: 0.9 },
        { key: 'name', label: 'Student', width: 2, link: r => `/students/${r.id}` },
        { key: 'batch', label: 'Class', width: 0.7 },
        { key: 'taken', label: 'Tests taken', type: 'number', width: 0.9 },
        { key: 'missed', label: 'Missed', type: 'number', width: 0.8 },
        { key: 'avg', label: 'Average', type: 'pct', width: 0.9 },
        { key: 'best', label: 'Best', type: 'pct', width: 0.8 },
        { key: 'worst', label: 'Lowest', type: 'pct', width: 0.8 },
      ],
      rows,
      summary: [
        { label: 'Tests in range', value: tests, raw: tests },
        { label: 'Class average', value: overall == null ? '-' : overall + '%', raw: overall ?? '' },
      ],
    };
  },
};

function run(query) {
  const type = TYPES.find(t => t.key === query.type) || TYPES[0];
  const preset = D.PRESETS.some(p => p[0] === query.preset) ? query.preset : 'this_month';
  const { from, to } = D.resolveRange(preset, query.from, query.to);
  const batchId = Number(query.batch) || null;
  const mode = ['Cash', 'UPI'].includes(query.mode) ? query.mode : '';
  const result = builders[type.key]({ from, to, batchId, mode });
  const batch = batchId ? allBatches().find(b => b.id === batchId) : null;
  const presetLabel = D.PRESETS.find(p => p[0] === preset)[1];
  const parts = [
    type.key === 'pending' ? `As of ${D.niceDate(to)}` : `${presetLabel}: ${D.niceDate(from)} – ${D.niceDate(to)}`,
    batch ? `Class ${batch.label}` : 'All classes',
  ];
  if (mode) parts.push(mode);
  return {
    ...result, type, preset, from, to, batchId, mode,
    title: type.label,
    subtitle: parts.join('  ·  '),
    filename: `${type.key}-${from}-to-${to}${batch ? '-' + batch.label : ''}`,
  };
}

module.exports = { TYPES, run };
