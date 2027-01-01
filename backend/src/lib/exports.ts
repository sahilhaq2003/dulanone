/** Tabular exports: CSV (formula-injection safe), Excel (exceljs) and simple PDF tables (pdfkit). */
import type { Response } from 'express';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';

import { Column, toCsv } from './csv.js';
export type { Column } from './csv.js';
export { csvCell, toCsv } from './csv.js';

export async function toXlsx(title: string, columns: Column[], rows: Record<string, unknown>[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Dulan One';
  const ws = wb.addWorksheet(title.slice(0, 31));
  ws.columns = columns.map((c) => ({ header: c.label, key: c.key, width: Math.min(60, Math.max(12, c.label.length + 4)) }));
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  for (const r of rows) {
    const out: Record<string, unknown> = {};
    for (const c of columns) {
      const v = r[c.key];
      out[c.key] = c.type === 'money' || c.type === 'number' ? (v == null || v === '' ? null : Number(v)) : typeof v === 'string' && /^[=+\-@]/.test(v) ? `'${v}` : v;
    }
    ws.addRow(out);
  }
  columns.forEach((c, i) => { if (c.type === 'money') ws.getColumn(i + 1).numFmt = '#,##0.00'; });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function toPdf(title: string, subtitle: string, columns: Column[], rows: Record<string, unknown>[]): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', layout: columns.length > 6 ? 'landscape' : 'portrait', margin: 36 });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const width = doc.page.width - 72;
  const colW = width / columns.length;
  doc.font('Helvetica-Bold').fontSize(14).fillColor('#111d34').text(title);
  doc.font('Helvetica').fontSize(9).fillColor('#5b6678').text(subtitle);
  doc.moveDown(0.8);
  const header = () => {
    const y = doc.y;
    doc.rect(36, y - 2, width, 16).fill('#eef1f7');
    doc.fillColor('#111d34').font('Helvetica-Bold').fontSize(8);
    columns.forEach((c, i) => doc.text(c.label, 36 + i * colW + 3, y + 2, { width: colW - 6, align: c.type === 'money' || c.type === 'number' ? 'right' : 'left', lineBreak: false }));
    doc.y = y + 18;
  };
  header();
  doc.font('Helvetica').fontSize(8).fillColor('#1c2b42');
  for (const r of rows) {
    const cells = columns.map((c) => {
      const v = r[c.key];
      return v == null ? '' : c.type === 'money' ? Number(v).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
    });
    // Long text wraps inside its own row, up to three lines.
    const height = Math.min(28, Math.max(9, ...cells.map((s) => (s ? doc.heightOfString(s, { width: colW - 6 }) : 0))));
    if (doc.y + height > doc.page.height - 50) { doc.addPage(); header(); doc.font('Helvetica').fontSize(8).fillColor('#1c2b42'); }
    const y = doc.y;
    columns.forEach((c, i) => {
      doc.text(cells[i]!, 36 + i * colW + 3, y, { width: colW - 6, align: c.type === 'money' || c.type === 'number' ? 'right' : 'left', height: height + 1, ellipsis: true });
    });
    doc.y = y + height + 4;
  }
  doc.end();
  return done;
}

export async function sendExport(res: Response, format: string, name: string, title: string, subtitle: string, columns: Column[], rows: Record<string, unknown>[]): Promise<void> {
  const safe = name.replace(/[^a-z0-9_-]+/gi, '-').slice(0, 80);
  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safe}.csv"`);
    res.end('﻿' + toCsv(columns, rows));
  } else if (format === 'xlsx') {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${safe}.xlsx"`);
    res.end(await toXlsx(title, columns, rows));
  } else if (format === 'pdf') {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safe}.pdf"`);
    res.end(await toPdf(title, subtitle, columns, rows));
  } else {
    res.json({ data: rows, columns });
  }
}
