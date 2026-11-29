const express = require('express');
const ExcelJS = require('exceljs');
const { allBatches, getSettings } = require('../db');
const reports = require('../reports');
const pdf = require('../pdf');
const D = require('../dates');

const r = express.Router();

r.get('/reports', (req, res) => {
  const rep = reports.run(req.query);
  const qs = new URLSearchParams({ type: rep.type.key, preset: rep.preset, from: rep.from, to: rep.to, batch: rep.batchId || '', mode: rep.mode }).toString();
  res.render('reports', { title: 'Reports', rep, types: reports.TYPES, presets: D.PRESETS, batches: allBatches(), qs });
});

function plain(col, v) {
  if (v == null) return '';
  return v;
}

r.get('/reports/export', async (req, res, next) => {
  try {
    const rep = reports.run(req.query);
    const format = req.query.format;
    const settings = getSettings();

    if (format === 'csv') {
      const esc = v => {
        const s = v == null ? '' : String(v);
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const lines = [rep.columns.map(c => esc(c.label)).join(',')];
      rep.rows.forEach(row => lines.push(rep.columns.map(c => esc(plain(c, row[c.key]))).join(',')));
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${rep.filename}.csv"`);
      return res.send('﻿' + lines.join('\r\n')); // BOM so Excel reads UTF-8
    }

    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      wb.creator = settings.center_name || 'Tuition app';
      const ws = wb.addWorksheet(rep.title.slice(0, 31));
      ws.addRow([settings.center_name || '']).font = { bold: true, size: 13 };
      ws.addRow([rep.title]).font = { bold: true, size: 12 };
      ws.addRow([rep.subtitle]).font = { color: { argb: 'FF6B7280' } };
      rep.summary.forEach(s => {
        const row = ws.addRow([s.label, s.raw]);
        if (s.money) row.getCell(2).numFmt = '₹#,##,##0';
        row.getCell(1).font = { color: { argb: 'FF6B7280' } };
        row.getCell(2).font = { bold: true };
      });
      ws.addRow([]);
      const header = ws.addRow(rep.columns.map(c => c.label));
      header.font = { bold: true };
      header.eachCell(cell => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE6F4F1' } };
        cell.border = { bottom: { style: 'thin', color: { argb: 'FF99F6E4' } } };
      });
      const headerRow = header.number;
      rep.rows.forEach(row => {
        const added = ws.addRow(rep.columns.map(c => {
          const v = row[c.key];
          if (v == null || v === '') return null;
          if (c.type === 'date') { const [y, m, d] = v.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); }
          if (c.type === 'pct') return v / 100;
          return v;
        }));
        rep.columns.forEach((c, i) => {
          const cell = added.getCell(i + 1);
          if (c.type === 'money') cell.numFmt = '₹#,##,##0';
          if (c.type === 'date') cell.numFmt = 'dd-mmm-yyyy';
          if (c.type === 'pct') cell.numFmt = '0.0%';
        });
      });
      ws.columns.forEach((col, i) => {
        const c = rep.columns[i];
        col.width = c ? Math.max(10, Math.min(40, Math.round((c.width || 1) * 12))) : 14;
      });
      ws.views = [{ state: 'frozen', ySplit: headerRow }];
      if (rep.rows.length) ws.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: headerRow, column: rep.columns.length } };
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${rep.filename}.xlsx"`);
      await wb.xlsx.write(res);
      return res.end();
    }

    if (format === 'pdf') {
      return pdf.tableReport(res, {
        title: rep.title, subtitle: rep.subtitle, columns: rep.columns, rows: rep.rows, settings, filename: rep.filename,
        summary: rep.summary.map(s => ({ ...s, pdf: s.money ? pdf.rs(s.raw) : s.value })),
      });
    }
    res.status(400).send('Unknown format');
  } catch (e) { next(e); }
});

module.exports = r;
