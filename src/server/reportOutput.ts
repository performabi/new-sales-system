// CSV and PDF for every report, built from the same rows the screen shows.
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import { localDateTime } from './dates.js';

export interface ReportPayload { data: Record<string, unknown>[]; columns: string[]; summary?: Record<string, unknown> }

const label = (s: string) => s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bPlu\b/, 'PLU').replace(/\bCogs\b/, 'COGS').replace(/\bPct\b/, '%');

function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+@\t\r]/.test(s) || (/^-/.test(s) && Number.isNaN(Number(s)))) s = `'${s}`; // never run as a spreadsheet formula
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(p: ReportPayload): string {
  const lines: string[] = [];
  if (p.summary) lines.push('Metric,Value', ...Object.entries(p.summary).map(([k, v]) => `${csvCell(label(k))},${csvCell(v)}`), '');
  lines.push(p.columns.join(','), ...p.data.map((r) => p.columns.map((c) => csvCell(r[c])).join(',')));
  return '\ufeff' + lines.join('\r\n');
}

const MONEY = /(^|_)(revenue|cogs|margin|price|cost|value|discount|ticket|total|basket)$/;
const money = (key: string, v: unknown) => (MONEY.test(key) && v !== null && v !== '' && !Number.isNaN(Number(v)) ? Number(v).toFixed(2) : v);

/** The built-in PDF fonts only cover Western characters. */
function printable(font: PDFFont, v: unknown): string {
  const s = v === null || v === undefined || v === '' ? '-' : String(v).replace(/[\r\n\t]+/g, ' ');
  return Array.from(s, (ch) => { try { font.encodeText(ch); return ch; } catch { return '?'; } }).join('');
}

function fit(font: PDFFont, text: string, size: number, width: number): string {
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  let s = text;
  while (s.length > 1 && font.widthOfTextAtSize(`${s}...`, size) > width) s = s.slice(0, -1);
  return `${s}...`;
}

export async function toPdf(input: ReportPayload, meta: { title: string; company: string; store: string; period: string }): Promise<Uint8Array> {
  const isMetricList = input.columns.join() === 'metric,value';
  const p: ReportPayload = {
    columns: input.columns,
    data: isMetricList ? input.data : input.data.map((r) => Object.fromEntries(input.columns.map((c) => [c, money(c, r[c])]))),
    summary: input.summary && Object.fromEntries(Object.entries(input.summary).map(([k, v]) => [k, money(k, v)])),
  };
  const doc = await PDFDocument.create();
  doc.setTitle(meta.title);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 841.89, H = 595.28, M = 36, size = 8.5, row = 16;
  const ink = rgb(0.13, 0.15, 0.18), soft = rgb(0.42, 0.45, 0.5), band = rgb(0.955, 0.96, 0.97);
  const sample = p.data.slice(0, 300);
  const numeric = p.columns.map((c) => sample.length > 0 && sample.every((r) => r[c] === null || r[c] === '' || r[c] === '—' || !Number.isNaN(Number(r[c]))));
  const want = p.columns.map((c) => Math.min(190, Math.max(bold.widthOfTextAtSize(label(c), size), ...sample.map((r) => font.widthOfTextAtSize(printable(font, r[c]), size))) + 12));
  const total = want.reduce((a, b) => a + b, 0);
  const widths = want.map((w) => (w * (W - 2 * M)) / total);

  let page = doc.addPage([W, H]);
  let y = H - M;
  const text = (s: string, x: number, yy: number, sz: number, f = font, color = ink) => page.drawText(printable(f, s), { x, y: yy, size: sz, font: f, color });
  text(meta.title, M, y - 16, 18, bold);
  text(meta.company, W - M - bold.widthOfTextAtSize(printable(bold, meta.company), 11), y - 13, 11, bold);
  text(`${meta.store}  |  ${meta.period}`, M, y - 34, 9.5, font, soft);
  y -= 52;

  if (p.summary) {
    const entries = Object.entries(p.summary);
    const w = (W - 2 * M - 8 * (entries.length - 1)) / entries.length;
    entries.forEach(([k, v], i) => {
      const x = M + i * (w + 8);
      page.drawRectangle({ x, y: y - 40, width: w, height: 40, color: band });
      text(fit(font, label(k), 8, w - 16), x + 8, y - 14, 8, font, soft);
      text(fit(bold, printable(bold, v), 13, w - 16), x + 8, y - 31, 13, bold);
    });
    y -= 56;
  }

  const cell = (s: string, i: number, x: number, yy: number, f: PDFFont) => {
    const t = fit(f, printable(f, s), size, widths[i] - 8);
    page.drawText(t, { x: numeric[i] ? x + widths[i] - 6 - f.widthOfTextAtSize(t, size) : x + 4, y: yy, size, font: f, color: ink });
  };
  const header = () => {
    let x = M;
    p.columns.forEach((c, i) => { cell(label(c), i, x, y - 11, bold); x += widths[i]; });
    page.drawLine({ start: { x: M, y: y - row }, end: { x: W - M, y: y - row }, thickness: 1, color: ink });
    y -= row;
  };
  header();
  p.data.forEach((r, n) => {
    if (y - row < M + 14) { page = doc.addPage([W, H]); y = H - M; header(); }
    if (n % 2) page.drawRectangle({ x: M, y: y - row, width: W - 2 * M, height: row, color: band });
    let x = M;
    p.columns.forEach((c, i) => { cell(r[c] as string, i, x, y - 11, font); x += widths[i]; });
    y -= row;
  });
  if (!p.data.length) text('No records for this period.', M + 4, y - 14, 10, font, soft);

  const pages = doc.getPages();
  const made = `Generated ${localDateTime(new Date()).slice(0, 16)}`;
  pages.forEach((pg, i) => {
    pg.drawText(made, { x: M, y: 20, size: 8, font, color: soft });
    const n = `Page ${i + 1} of ${pages.length}`;
    pg.drawText(n, { x: W - M - font.widthOfTextAtSize(n, 8), y: 20, size: 8, font, color: soft });
  });
  return doc.save();
}
