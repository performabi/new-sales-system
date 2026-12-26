// Receipt layout and ESC/POS bytes. Shared by the browser till and the installed till.
import type { ReceiptDesign } from '../lib/receiptDesign';
import type { ReceiptLine } from './interfaces';

// Code page 858: the printer's own numbers for characters outside plain ASCII
const CP858: Record<string, number> = {
  '£': 0x9c, '€': 0xd5, 'é': 0x82, 'è': 0x8a, 'ê': 0x88, 'à': 0x85, 'â': 0x83, 'ä': 0x84, 'á': 0xa0, 'ç': 0x87, 'í': 0xa1,
  'ñ': 0xa4, 'ó': 0xa2, 'ö': 0x94, 'ô': 0x93, 'ú': 0xa3, 'ü': 0x81, 'É': 0x90, 'ã': 0xc6, 'õ': 0xe4, '½': 0xab, '¼': 0xac, '°': 0xf8,
};
const PLAIN: Record<string, string> = { '×': 'x', '–': '-', '—': '-', '‘': "'", '’': "'", '“': '"', '”': '"', '…': '...', '•': '*' };

function encode(text: string): number[] {
  const out: number[] = [];
  for (const ch of text.normalize('NFC')) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code < 0x7f) out.push(code);
    else if (CP858[ch]) out.push(CP858[ch]);
    else for (const c of PLAIN[ch] ?? ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '')) out.push(c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) < 0x7f ? c.charCodeAt(0) : 0x3f);
  }
  return out;
}

const wrap = (s: string, w: number): string[] => {
  const lines: string[] = []; let cur = '';
  for (let word of s.split(/\s+/)) {
    while (word.length > w) { if (cur) { lines.push(cur); cur = ''; } lines.push(word.slice(0, w)); word = word.slice(w); }
    if (!cur) cur = word; else if (cur.length + 1 + word.length <= w) cur += ` ${word}`; else { lines.push(cur); cur = word; }
  }
  lines.push(cur);
  return lines;
};

/** Text of one line, amounts pushed to the right edge. */
export function layout(line: ReceiptLine, columns: number): string[] {
  if (line.type === 'rule') return ['-'.repeat(columns)];
  const text = line.text ?? '';
  if (line.value === undefined) return wrap(text, line.type === 'title' ? Math.floor(columns / 2) : columns);
  const rows = wrap(text, columns - line.value.length - 1);
  rows[rows.length - 1] = rows[rows.length - 1].padEnd(columns - line.value.length) + line.value;
  return rows;
}

export function buildReceipt(lines: ReceiptLine[], columns = 48): Uint8Array {
  const out: number[] = [0x1b, 0x40, 0x1b, 0x74, 19]; // reset, code page 858
  for (const l of lines) {
    if (l.type === 'image') {
      if (l.image) { // GS v 0: a picture, one bit per dot
        const across = l.image.w / 8;
        out.push(0x1b, 0x61, 1, 0x1d, 0x76, 0x30, 0, across & 0xff, across >> 8, l.image.h & 0xff, l.image.h >> 8);
        for (const c of atob(l.image.bits)) out.push(c.charCodeAt(0));
        out.push(0x0a);
      }
      continue;
    }
    if (l.type === 'barcode') { // the printer draws the 13-digit barcode itself, with the number under it
      if (/^\d{13}$/.test(l.text ?? '')) out.push(0x1b, 0x61, 1, 0x1d, 0x68, 70, 0x1d, 0x77, 3, 0x1d, 0x48, 2, 0x1d, 0x6b, 67, 13, ...encode(l.text!), 0x0a);
      continue;
    }
    const centred = l.type === 'title' || l.type === 'center';
    out.push(0x1b, 0x61, centred ? 1 : 0, 0x1b, 0x45, l.type === 'title' || l.type === 'bold' ? 1 : 0, 0x1d, 0x21, l.type === 'title' ? 0x11 : 0);
    for (const row of layout(l, columns)) out.push(...encode(row), 0x0a);
  }
  out.push(0x1b, 0x45, 0, 0x1d, 0x21, 0, 0x1b, 0x64, 4, 0x1d, 0x56, 0x00); // feed, cut
  return Uint8Array.from(out);
}

export function drawerKickBytes(pin: 0 | 1 = 0): Uint8Array {
  return Uint8Array.from([0x1b, 0x70, pin, 0x19, 0xfa]);
}

export interface ReceiptStore extends Partial<ReceiptDesign> { name?: string; address?: string; postcode?: string; vat_number?: string }
export interface ReceiptItem { plu_id?: string | null; by_weight?: boolean; plu_name?: string; quantity?: number; unit_price?: number; total_price?: number; vat_class?: string; vat_amount?: number }
export interface ReceiptTx {
  transaction_id?: string; client_sale_id?: string; created_at?: string; payment_method?: string; payment_note?: string | null;
  served_by?: string | null; users?: { full_name?: string | null } | null; total_amount?: number; discount_amount?: number; vat_total?: number | null; cash_given?: number | null; change_due?: number | null; status?: string; refund_of?: string | null;
  sale_items?: ReceiptItem[];
}

const METHOD: Record<string, string> = { cash: 'Cash', card: 'Card', contactless: 'Contactless', transfer: 'Bank transfer', bank_transfer: 'Bank transfer' };

/** The same number on the receipt, the till and at head office, online or not. */
export const receiptNumber = (tx: ReceiptTx) => String(tx.client_sale_id || tx.transaction_id || '').slice(0, 8).toUpperCase();

export function buildReceiptLines(tx: ReceiptTx, store: ReceiptStore, symbol = '£', copy = false): ReceiptLine[] {
  const back = !!tx.refund_of; // refunds are stored as negative amounts and printed as positive ones
  const money = (n: unknown) => `${symbol}${(back ? Math.abs(Number(n ?? 0)) : Number(n ?? 0)).toFixed(2)}`;
  const at = tx.created_at ? new Date(tx.created_at) : new Date();
  const own = (text?: string): ReceiptLine[] => (text ? text.split('\n').map((t) => ({ type: 'center', text: t })) : []);
  const lines: ReceiptLine[] = [];
  if (store.header_image) lines.push({ type: 'image', image: store.header_image });
  lines.push({ type: 'title', text: store.name || 'Store' });
  if (store.address) lines.push({ type: 'center', text: [store.address, store.postcode].filter(Boolean).join(', ') });
  if (store.vat_number) lines.push({ type: 'center', text: `VAT No. ${store.vat_number}` });
  lines.push(...own(store.header_text));
  lines.push({ type: 'center', text: `${at.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })} ${at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` });
  lines.push({ type: 'center', text: `Receipt ${receiptNumber(tx)}` });
  const served = tx.served_by || tx.users?.full_name;
  if (store.show_server !== false && served) lines.push({ type: 'center', text: `Served by ${String(served).split(' ')[0]}` });
  if (copy) lines.push({ type: 'bold', text: '** COPY **' });
  if (back) lines.push({ type: 'title', text: 'REFUND' });
  if (tx.status === 'void') lines.push({ type: 'title', text: 'VOID' });
  lines.push({ type: 'rule' });
  // Where a sale mixes VAT rates, the standard-rated items are marked
  const items = tx.sale_items || [];
  const mixed = items.some((i) => i.vat_class === 'standard') && items.some((i) => i.vat_class && i.vat_class !== 'standard');
  const mark = (i: ReceiptItem) => (mixed && i.vat_class === 'standard' ? ' *' : '');
  for (const i of items) {
    const qty = back ? Math.abs(Number(i.quantity ?? 0)) : Number(i.quantity ?? 0);
    lines.push({ type: 'text', text: `${i.plu_name || 'Item'}${mark(i)}`, value: money(i.total_price ?? qty * Number(i.unit_price ?? 0)) });
    if (i.by_weight || !Number.isInteger(qty)) lines.push({ type: 'text', text: `  ${qty.toFixed(3)} kg @ ${money(i.unit_price)}/kg` });
    else if (qty !== 1) lines.push({ type: 'text', text: `  ${qty} @ ${money(i.unit_price)}` });
  }
  lines.push({ type: 'rule' });
  if (store.show_items !== false && items.length) lines.push({ type: 'text', text: 'Items', value: String(items.length) });
  if (Number(tx.discount_amount) > 0) lines.push({ type: 'text', text: 'Cashback used', value: `-${money(tx.discount_amount)}` });
  lines.push({ type: 'bold', text: back ? 'REFUNDED' : 'TOTAL', value: money(tx.total_amount) });
  lines.push({ type: 'text', text: METHOD[tx.payment_method || ''] || 'Paid', value: money(tx.cash_given ?? tx.total_amount) });
  if (tx.cash_given != null) lines.push({ type: 'text', text: 'Change', value: money(tx.change_due) });
  if (back && Number(tx.discount_amount) < 0) lines.push({ type: 'text', text: 'Cashback returned to card', value: money(tx.discount_amount) });
  if (Number(tx.vat_total) !== 0 && tx.vat_total != null) lines.push({ type: 'text', text: 'Includes VAT at 20%', value: money(tx.vat_total) });
  if (mixed) lines.push({ type: 'text', text: '* standard rate VAT' });
  if (back && tx.payment_note) lines.push({ type: 'text', text: `Reason: ${tx.payment_note}` });
  lines.push({ type: 'rule' });
  if (back) lines.push({ type: 'center', text: 'Please keep this receipt' });
  else if (!store.footer_text) lines.push({ type: 'center', text: 'Thank you for your custom!' });
  lines.push(...own(store.footer_text));
  if (store.footer_image) lines.push({ type: 'image', image: store.footer_image });
  return lines;
}

/** Sale lines don't say how an item is sold, so take it from the product list: 2.000 kg is not "2 @". */
export const withWeights = <T extends ReceiptTx>(tx: T, products: Array<{ plu_id: string; uses_scale?: boolean }>): T => {
  const weighed = new Set(products.filter((p) => p.uses_scale).map((p) => p.plu_id));
  return { ...tx, sale_items: tx.sale_items?.map((i) => ({ ...i, by_weight: !!i.plu_id && weighed.has(i.plu_id) })) };
};

/** The end-of-day slip: the same figures as the screen. */
export function buildCashUpLines(c: any, store: ReceiptStore, symbol = '£'): ReceiptLine[] {
  const f = c.figures || {};
  const money = (n: unknown) => { const v = Number(n ?? 0); return `${v < 0 ? '-' : ''}${symbol}${Math.abs(v).toFixed(2)}`; };
  const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const row = (text: string, value: string): ReceiptLine => ({ type: 'text', text, value });
  return [
    { type: 'title', text: 'CASH-UP' }, { type: 'center', text: [store.name, c.till_name].filter(Boolean).join(', ') },
    { type: 'center', text: `${when(c.opened_at)} to ${when(c.closed_at)}` }, { type: 'center', text: `Counted by ${c.closed_by_name || 'staff'}` }, { type: 'rule' },
    row('Sales', String(f.sales_count ?? 0)), row('Refunds', `${f.refund_count ?? 0} (${money(f.refunds)})`), row('Voids', String(f.void_count ?? 0)),
    { type: 'bold', text: 'NET SALES', value: money(f.net_sales) }, row('Cash', money(f.cash)), row('Card', money(f.card)), row('Bank transfer', money(f.transfer)), row('VAT included', money(f.vat)), row('Cashback used', money(f.cashback_used)),
    { type: 'rule' }, row('Float at start', money(c.float_start)), row('Cash sales less refunds', money(f.cash)),
    ...(Number(f.late_voids) ? [row('Voids of earlier sales', money(-Number(f.late_voids)))] : []),
    ...(f.movements || []).map((m: any) => row(String(m.reason), money(m.amount))),
    { type: 'bold', text: 'EXPECTED', value: money(c.expected_cash) }, { type: 'bold', text: 'COUNTED', value: money(c.counted_cash) },
    { type: 'bold', text: Number(c.difference) === 0 ? 'EXACT' : Number(c.difference) > 0 ? 'OVER' : 'SHORT', value: money(c.difference) },
    { type: 'rule' }, row('Left in drawer', money(c.float_left)), row('To bank', money(Number(c.counted_cash) - Number(c.float_left))),
    ...(c.note ? [{ type: 'text', text: `Note: ${c.note}` } as ReceiptLine] : []),
  ];
}
