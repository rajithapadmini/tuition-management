const PDFDocument = require('pdfkit');
const D = require('./dates');

// Built-in PDF fonts have no ₹ glyph, so PDFs use "Rs.".
const rs = n => 'Rs. ' + Math.round(Number(n) || 0).toLocaleString('en-IN');

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function two(n) { return n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : ''); }
function three(n) { return (n >= 100 ? ONES[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' : '') : '') + (n % 100 ? two(n % 100) : ''); }
function inWords(num) {
  num = Math.round(num);
  if (num === 0) return 'Zero';
  const parts = [];
  const crore = Math.floor(num / 1e7); num %= 1e7;
  const lakh = Math.floor(num / 1e5); num %= 1e5;
  const thousand = Math.floor(num / 1e3); num %= 1e3;
  if (crore) parts.push(three(crore) + ' Crore');
  if (lakh) parts.push(two(lakh) + ' Lakh');
  if (thousand) parts.push(two(thousand) + ' Thousand');
  if (num) parts.push(three(num));
  return parts.join(' ');
}

const INK = '#1f2937', MUTED = '#6b7280', LINE = '#e5e7eb', ACCENT = '#0f766e';

function receipt(res, { p, s, settings, collectedBy }) {
  const doc = new PDFDocument({ size: 'A5', margin: 36, info: { Title: `Receipt ${p.receipt_no}` } });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${p.receipt_no}.pdf"`);
  doc.pipe(res);
  const W = doc.page.width - 72;

  doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(16).text(settings.center_name || 'Tuition Center', { width: W });
  doc.fillColor(MUTED).font('Helvetica').fontSize(9);
  if (settings.center_address) doc.text(settings.center_address, { width: W });
  if (settings.center_phone) doc.text('Phone: ' + settings.center_phone, { width: W });
  doc.moveDown(0.6);
  doc.strokeColor(LINE).moveTo(36, doc.y).lineTo(36 + W, doc.y).stroke();
  doc.moveDown(0.8);

  doc.fillColor(INK).font('Helvetica-Bold').fontSize(13).text('FEE RECEIPT', { continued: false });
  if (p.voided) {
    doc.fillColor('#b91c1c').fontSize(11).text('CANCELLED' + (p.void_reason ? ' - ' + p.void_reason : ''));
  }
  doc.moveDown(0.5);

  const row = (label, value) => {
    const y = doc.y;
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(label, 36, y, { width: 120 });
    doc.font('Helvetica-Bold').fillColor(INK).text(value || '-', 160, y, { width: W - 124 });
    doc.moveDown(0.35);
  };
  row('Receipt no.', p.receipt_no);
  row('Date', D.niceDate(p.paid_on));
  row('Student', s.name);
  row('Roll no.', s.roll_no);
  row('Class', `${s.class}-${s.division}`);
  row('Fee for', p.months_covered || '-');
  row('Payment mode', p.mode);
  if (p.note) row('Note', p.note);

  doc.moveDown(0.6);
  const boxY = doc.y;
  doc.roundedRect(36, boxY, W, 58, 6).fillAndStroke('#f0fdfa', '#99f6e4');
  doc.fillColor(MUTED).font('Helvetica').fontSize(9).text('AMOUNT RECEIVED', 50, boxY + 10);
  doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(20).text(rs(p.amount), 50, boxY + 22);
  doc.fillColor(MUTED).font('Helvetica-Oblique').fontSize(8.5).text(`Rupees ${inWords(p.amount)} only`, 50, boxY + 44, { width: W - 28 });
  doc.y = boxY + 70;

  if (p.balance_after != null && !p.voided) {
    const bal = p.balance_after;
    doc.font('Helvetica').fontSize(10).fillColor(INK)
      .text(bal > 0 ? `Balance pending after this payment: ${rs(bal)}` : bal < 0 ? `Advance paid (credit): ${rs(-bal)}` : 'All dues cleared. Thank you!', 36, doc.y, { width: W });
  }

  doc.moveDown(2.5);
  const sy = doc.y;
  doc.fontSize(9).fillColor(MUTED).text(collectedBy ? `Collected by ${collectedBy}` : '', 36, sy, { width: W / 2 });
  doc.strokeColor(LINE).moveTo(36 + W - 140, sy + 10).lineTo(36 + W, sy + 10).stroke();
  doc.text('Authorised signature', 36 + W - 140, sy + 14, { width: 140, align: 'center' });

  doc.fontSize(7.5).fillColor(MUTED).text('This is a computer-generated receipt.', 36, doc.page.height - 50, { width: W, align: 'center' });
  doc.end();
}

// Generic table report PDF (landscape A4), used by report exports.
function tableReport(res, { title, subtitle, columns, rows, summary, settings, filename }) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 32, bufferPages: true, info: { Title: title } });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}.pdf"`);
  doc.pipe(res);
  const W = doc.page.width - 64;
  const X0 = 32;

  doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(14).text(settings.center_name || 'Tuition Center');
  doc.fillColor(INK).fontSize(12).text(title);
  if (subtitle) doc.fillColor(MUTED).font('Helvetica').fontSize(9).text(subtitle);
  if (summary && summary.length) {
    doc.moveDown(0.3).fillColor(INK).font('Helvetica').fontSize(9)
      .text(summary.map(s => `${s.label}: ${s.pdf ?? s.value}`).join('     '));
  }
  doc.moveDown(0.6);

  // Column widths proportional to the declared weights.
  const totalW = columns.reduce((a, c) => a + (c.width || 1), 0);
  const widths = columns.map(c => (W * (c.width || 1)) / totalW);
  const cell = (c, v) => {
    if (v == null || v === '') return '';
    if (c.type === 'money') return rs(v);
    if (c.type === 'date') return D.niceDate(v);
    if (c.type === 'pct') return v + '%';
    return String(v);
  };

  const header = () => {
    const y = doc.y;
    doc.rect(X0, y - 2, W, 16).fill('#f3f4f6');
    let x = X0;
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(8.5);
    columns.forEach((c, i) => {
      doc.text(c.label, x + 3, y + 2, { width: widths[i] - 6, align: c.type === 'money' || c.type === 'number' || c.type === 'pct' ? 'right' : 'left', lineBreak: false });
      x += widths[i];
    });
    doc.y = y + 16;
  };
  header();
  doc.font('Helvetica').fontSize(8.5);
  rows.forEach((r, idx) => {
    const texts = columns.map(c => cell(c, r[c.key]));
    const h = Math.max(14, ...texts.map((t, i) => doc.heightOfString(t, { width: widths[i] - 6 }) + 4));
    if (doc.y + h > doc.page.height - 40) { doc.addPage(); header(); doc.font('Helvetica').fontSize(8.5); }
    const y = doc.y;
    if (idx % 2) doc.rect(X0, y, W, h).fill('#fafafa');
    let x = X0;
    doc.fillColor(INK);
    texts.forEach((t, i) => {
      const c = columns[i];
      doc.text(t, x + 3, y + 2, { width: widths[i] - 6, align: c.type === 'money' || c.type === 'number' || c.type === 'pct' ? 'right' : 'left' });
      x += widths[i];
    });
    doc.y = y + h;
  });
  if (!rows.length) doc.fillColor(MUTED).text('No records for this filter.', X0, doc.y + 6);

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.fontSize(7.5).fillColor(MUTED).text(`Generated ${D.niceDate(D.today())}  ·  Page ${i + 1} of ${range.count}`,
      X0, doc.page.height - 26, { width: W, align: 'right', lineBreak: false });
  }
  doc.end();
}

module.exports = { receipt, tableReport, inWords, rs };
