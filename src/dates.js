// All dates are plain 'YYYY-MM-DD' strings in the center's time zone.
const TZ = process.env.APP_TZ || 'Asia/Kolkata';

const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

function today() {
  return fmt.format(new Date());
}
function toUTC(d) {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day));
}
function iso(dt) {
  return dt.toISOString().slice(0, 10);
}
function addDays(d, n) {
  const dt = toUTC(d);
  dt.setUTCDate(dt.getUTCDate() + n);
  return iso(dt);
}
function period(d) {
  return d.slice(0, 7);
}
function addMonths(p, n) {
  const [y, m] = p.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + n, 1));
  return iso(dt).slice(0, 7);
}
function monthStart(p) {
  return `${p}-01`;
}
function monthEnd(p) {
  return addDays(monthStart(addMonths(p, 1)), -1);
}
function isValidDate(d) {
  return typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(toUTC(d)) && iso(toUTC(d)) === d;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function periodLabel(p) {
  const [y, m] = p.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}
function niceDate(d) {
  if (!d) return '';
  const [y, m, day] = d.split('-').map(Number);
  return `${String(day).padStart(2, '0')} ${MONTHS[m - 1]} ${y}`;
}

// Date-range presets used by reports.
const PRESETS = [
  ['today', 'Today'],
  ['yesterday', 'Yesterday'],
  ['last7', 'Last 7 days'],
  ['last30', 'Last 30 days'],
  ['this_month', 'This month'],
  ['last_month', 'Last month'],
  ['this_year', 'This year'],
  ['custom', 'Custom range'],
];

function resolveRange(preset, from, to) {
  const t = today();
  const p = period(t);
  switch (preset) {
    case 'today': return { from: t, to: t };
    case 'yesterday': { const y = addDays(t, -1); return { from: y, to: y }; }
    case 'last7': return { from: addDays(t, -6), to: t };
    case 'last30': return { from: addDays(t, -29), to: t };
    case 'last_month': { const lm = addMonths(p, -1); return { from: monthStart(lm), to: monthEnd(lm) }; }
    case 'this_year': return { from: `${t.slice(0, 4)}-01-01`, to: t };
    case 'custom':
      if (isValidDate(from) && isValidDate(to)) return from <= to ? { from, to } : { from: to, to: from };
      return { from: monthStart(p), to: t };
    case 'this_month':
    default: return { from: monthStart(p), to: t };
  }
}

module.exports = {
  TZ, today, addDays, period, addMonths, monthStart, monthEnd, isValidDate,
  periodLabel, niceDate, PRESETS, resolveRange,
};
