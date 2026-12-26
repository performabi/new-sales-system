// The printed pages: shelf price tickets, counter pack labels and receipts on an ordinary printer.
import { ean13Bars, emphasise, type LabelDesign, type ProductLabel } from './labelDesign';
import { escapeHtml as safe } from './printHtml';
import { layout } from '../devices/escpos';
import type { ReceiptLine } from '../devices/interfaces';

/** Width matters: a barcode narrower than about 30 mm will not scan reliably. */
export function barcodeSvg(code: string, widthMm = 33, heightMm = 12): string {
  const bars = ean13Bars(code);
  if (!bars) return '';
  const rects = [...bars].map((b, x) => (b === '1' ? `<rect x="${x + 9}" y="0" width="1" height="50"/>` : '')).join('');
  const tall = Math.round((113 * heightMm) / widthMm);
  return `<svg class="bar" viewBox="0 0 113 ${tall}" style="width:${widthMm}mm;height:${heightMm}mm" fill="#000">${rects.replace(/height="50"/g, `height="${tall - 11}"`)}<text x="56" y="${tall - 1}" font-size="11" text-anchor="middle" font-family="monospace">${code}</text></svg>`;
}

const page = (size: string, css: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>Print</title><style>
  @page { size: ${size}; margin: 0; } * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  ${css}</style></head><body>${body}</body></html>`;

// ---------------- shelf tickets ----------------
export interface TicketSize { id: string; name: string; sheet: [number, number]; cols: number; rows: number; w: number; h: number; top: number; left: number }
export const TICKET_SIZES: TicketSize[] = [
  { id: 'a4-24', name: 'Small shelf edge, 70 × 37 mm (24 on A4)', sheet: [210, 297], cols: 3, rows: 8, w: 70, h: 37, top: 0, left: 0 },
  { id: 'a4-10', name: 'Counter card, 90 × 55 mm (10 on A4)', sheet: [210, 297], cols: 2, rows: 5, w: 90, h: 55, top: 11, left: 15 },
  { id: 'a4-4', name: 'Large card, A6 105 × 148 mm (4 on A4)', sheet: [210, 297], cols: 2, rows: 2, w: 105, h: 148, top: 0, left: 0 },
  { id: 'a4-1', name: 'Window poster, A4 (1 per page)', sheet: [210, 297], cols: 1, rows: 1, w: 210, h: 297, top: 0, left: 0 },
  { id: 'roll-58', name: 'Label printer, 58 × 40 mm', sheet: [58, 40], cols: 1, rows: 1, w: 58, h: 40, top: 0, left: 0 },
  { id: 'roll-100', name: 'Label printer, 100 × 50 mm', sheet: [100, 50], cols: 1, rows: 1, w: 100, h: 50, top: 0, left: 0 },
];

export interface Ticket { name: string; plu_number: string; price: number; by_weight: boolean; allergens: string[]; ean: string | null }

export function ticketHtml(t: Ticket, size: TicketSize, d: LabelDesign, store: string, badge: string): string {
  const tall = size.h > size.w;
  // Everything scales from the card: the price is what must be read from across the counter
  const unit = Math.min(size.h / 37, size.w / 70);
  const mm = (n: number) => `${(n * unit).toFixed(2)}mm`;
  const price = `£${t.price.toFixed(2)}`;
  // Upright cards put "per kg" under the price, so the figures can be much bigger
  const priceMm = tall ? Math.min(30 * unit, ((size.w - 8) / price.length) * 1.7) : Math.min(14 * unit, ((size.w - 6) / (price.length + (t.by_weight ? 1.6 : 0))) * 1.55);
  const head = d.tagline || store;
  const barcode = d.show_barcode && t.ean && size.h >= 40 ? barcodeSvg(t.ean, Math.min(37, Math.max(31, 25 * unit)), Math.min(16, 9 * unit)) : '';
  return `<div class="t" style="width:${size.w}mm;height:${size.h}mm">
    <div class="h" style="background:${d.accent};min-height:${mm(6.5)};padding:${mm(1)} ${mm(2)}">
      ${d.logo ? `<img src="${d.logo}" style="height:${mm(5)}" alt="">` : ''}<span style="font-size:${mm(head.length > 22 ? 2.3 : 2.8)}">${safe(head)}</span>
      ${badge ? `<b style="font-size:${mm(2.8)};padding:${mm(0.4)} ${mm(1.2)}">${safe(badge)}</b>` : ''}
    </div>
    <div class="m" style="padding:${mm(0.8)} ${mm(2)}">
      <div class="n" style="font-size:${mm((t.name.length > 26 ? 3.4 : 4.2) * (tall ? 1.6 : 1))}">${safe(t.name)}</div>
      <div class="p" style="font-size:${priceMm.toFixed(2)}mm">${price}${t.by_weight ? `<small style="font-size:0.34em${tall ? ';display:block;margin:0' : ''}">per kg</small>` : ''}</div>
      ${d.show_allergens && t.allergens.length ? `<div class="a" style="font-size:${mm(2.2)}">Contains: <b>${safe(t.allergens.join(', '))}</b></div>` : ''}
      ${barcode}
    </div>
    <div class="f" style="font-size:${mm(1.9)};padding:0 ${mm(2)} ${mm(0.8)}"><span>${safe(d.note)}</span><span>${d.show_number ? `PLU ${safe(t.plu_number)}` : ''}</span></div>
  </div>`;
}

const TICKET_CSS = `.sheet { display: grid; page-break-after: always; overflow: hidden; } .sheet:last-child { page-break-after: auto; }
  .t { display: flex; flex-direction: column; overflow: hidden; outline: 0.1mm dashed #bbb; outline-offset: -0.1mm; }
  .h { display: flex; align-items: center; justify-content: space-between; gap: 2mm; color: #fff; font-weight: 700; } .h span { flex: 1; line-height: 1.05; max-height: 2.1em; overflow: hidden; }
  .h img { max-width: 40%; object-fit: contain; background: #fff; border-radius: 0.6mm; } .h b { background: #fff; color: #000; border-radius: 0.6mm; text-transform: uppercase; white-space: nowrap; }
  .m { flex: 1; min-height: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; overflow: hidden; }
  .n { font-weight: 700; line-height: 1.1; } .p { font-weight: 800; line-height: 1.05; white-space: nowrap; } .p small { font-weight: 700; margin-left: 0.15em; }
  .a { line-height: 1.15; } .f { display: flex; justify-content: space-between; gap: 2mm; color: #333; } .bar { display: block; }`;

export function ticketsPage(tickets: Ticket[], size: TicketSize, d: LabelDesign, store: string, badge: string): string {
  const per = size.cols * size.rows;
  const sheets = Array.from({ length: Math.ceil(tickets.length / per) }, (_, i) => `<div class="sheet" style="width:${size.sheet[0]}mm;height:${size.sheet[1] - 0.5}mm;padding:${size.top}mm 0 0 ${size.left}mm;grid-template-columns:repeat(${size.cols},${size.w}mm);grid-auto-rows:${size.h}mm;align-content:start">${tickets.slice(i * per, i * per + per).map((t) => ticketHtml(t, size, d, store, badge)).join('')}</div>`);
  return page(`${size.sheet[0]}mm ${size.sheet[1]}mm`, TICKET_CSS, sheets.join(''));
}

// ---------------- counter pack labels ----------------
export interface Pack {
  name: string; kg: number; price_per_kg: number; total: number; allergens: string[]; barcode: string | null;
  packed: Date; details: ProductLabel; store: string; address: string; symbol?: string;
}
export const dueDate = (p: Pick<Pack, 'packed' | 'details'>) => (p.details.use_by_days == null ? null : new Date(p.packed.getFullYear(), p.packed.getMonth(), p.packed.getDate() + p.details.use_by_days));
export const ukDate = (d: Date) => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

export function packPage(p: Pack, d: LabelDesign): string {
  const money = (n: number) => `${p.symbol || '£'}${n.toFixed(2)}`;
  const due = dueDate(p);
  const ingredients = emphasise(p.details.ingredients).map((x) => (x.allergen ? `<b>${safe(x.text.toUpperCase())}</b>` : safe(x.text))).join('');
  const css = `body { width: ${d.pack_width}mm; height: ${d.pack_height - 0.5}mm; overflow: hidden; }
    .l { width: 100%; height: 100%; padding: 2mm; display: flex; flex-direction: column; gap: 0.7mm; font-size: 2.5mm; line-height: 1.2; }
    .top { display: flex; align-items: center; gap: 2mm; border-bottom: 0.4mm solid #000; padding-bottom: 0.8mm; font-weight: 700; } .top img { height: 6mm; max-width: 40%; object-fit: contain; filter: grayscale(1); }
    h1 { font-size: 4.2mm; line-height: 1.1; } .row { display: flex; justify-content: space-between; align-items: flex-end; gap: 2mm; } .total { font-size: 7mm; font-weight: 800; line-height: 1; }
    .bar { display: block; margin: auto auto 0; flex: none; } .l > * { flex: none; }`;
  return page(`${d.pack_width}mm ${d.pack_height}mm`, css, `<div class="l" data-fit>
    <div class="top">${d.logo ? `<img src="${d.logo}" alt="">` : ''}<span>${safe(p.store)}</span></div>
    <h1>${safe(p.name)}</h1>
    <div class="row"><div>${p.kg.toFixed(3)} kg<br>${money(p.price_per_kg)} per kg</div><div class="total">${money(p.total)}</div></div>
    <div class="row"><span>Packed ${ukDate(p.packed)}</span>${due ? `<b>Use by ${ukDate(due)}</b>` : ''}</div>
    ${ingredients ? `<div>Ingredients: ${ingredients}</div>` : p.allergens.length ? `<div><b>Contains: ${safe(p.allergens.join(', ').toUpperCase())}</b></div>` : ''}
    ${p.details.origin ? `<div>${safe(p.details.origin)}</div>` : ''}
    ${p.details.storage ? `<div>${safe(p.details.storage)}</div>` : ''}
    <div>${safe(p.address)}</div>
    ${p.barcode ? barcodeSvg(p.barcode, Math.min(37, d.pack_width - 6), 11) : ''}
  </div>`);
}

// ---------------- receipt on an ordinary printer ----------------
export function receiptPage(lines: ReceiptLine[], columns = 48): string {
  const narrow = columns <= 34; const paper = narrow ? 58 : 80; const print = narrow ? 48 : 72;
  const size = (print / columns / 0.6).toFixed(2); // a fixed-width letter is about 0.6 of its height
  const body = lines.map((l) => {
    if (l.type === 'image') return l.image ? `<img src="${l.image.data}" style="width:${Math.min(100, (l.image.w / 576) * 100)}%" alt="">` : '';
    if (l.type === 'barcode') return l.text ? barcodeSvg(l.text) : '';
    const cls = l.type === 'title' ? 'title' : l.type === 'center' ? 'mid' : l.type === 'bold' ? 'b' : '';
    return layout(l, columns).map((row) => `<pre class="${cls}">${safe(l.type === 'title' || l.type === 'center' ? row.trim() : row)}</pre>`).join('');
  }).join('');
  return page(`${paper}mm auto`, `body { width: ${print}mm; margin: 0 auto; padding: 3mm 0 6mm; }
    pre { font-family: 'Courier New', monospace; font-size: ${size}mm; line-height: 1.3; white-space: pre-wrap; }
    .mid, .title { text-align: center; } .title { font-size: ${(Number(size) * 1.8).toFixed(2)}mm; font-weight: 700; } .b { font-weight: 700; }
    img, .bar { display: block; margin: 1mm auto; }`, body);
}

/** The same label for the till's own receipt printer. */
export function packLines(p: Pack): ReceiptLine[] {
  const money = (n: number) => `${p.symbol || '£'}${n.toFixed(2)}`;
  const due = dueDate(p);
  const text = (t: string): ReceiptLine => ({ type: 'text', text: t });
  const ingredients = emphasise(p.details.ingredients).map((x) => (x.allergen ? x.text.toUpperCase() : x.text)).join('');
  return [
    { type: 'center', text: p.store }, { type: 'title', text: p.name }, { type: 'rule' },
    { type: 'text', text: `${p.kg.toFixed(3)} kg @ ${money(p.price_per_kg)}/kg` },
    { type: 'title', text: money(p.total) },
    text(`Packed ${ukDate(p.packed)}`), ...(due ? [{ type: 'bold', text: `Use by ${ukDate(due)}` } as ReceiptLine] : []),
    ...(ingredients ? [text(`Ingredients: ${ingredients}`)] : p.allergens.length ? [{ type: 'bold', text: `Contains: ${p.allergens.join(', ').toUpperCase()}` } as ReceiptLine] : []),
    ...[p.details.origin, p.details.storage, p.address].filter(Boolean).map(text),
    ...(p.barcode ? [{ type: 'barcode', text: p.barcode } as ReceiptLine] : []),
  ];
}
