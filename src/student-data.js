const { db } = require('./db');

function attendanceSummary(studentId, from) {
  const r = db.prepare(`SELECT SUM(status='P') present, COUNT(*) total FROM attendance WHERE student_id = ? AND date >= ?`)
    .get(studentId, from || '0000');
  return { present: r.present || 0, total: r.total || 0, pct: r.total ? Math.round((r.present / r.total) * 100) : null };
}

function marksFor(studentId) {
  return db.prepare(`SELECT t.id, t.name, t.subject, t.test_date, t.max_marks, m.score, m.absent
    FROM marks m JOIN tests t ON t.id = m.test_id WHERE m.student_id = ? ORDER BY t.test_date DESC, t.id DESC`).all(studentId)
    .map(m => ({ ...m, pct: m.absent || m.score == null ? null : Math.round((m.score / m.max_marks) * 1000) / 10 }));
}

module.exports = { attendanceSummary, marksFor };
