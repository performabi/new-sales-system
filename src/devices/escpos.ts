// Receipt layout and ESC/POS bytes. Shared by the browser till and the installed till.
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

export interface ReceiptStore { name?: string; address?: string; postcode?: string; vat_number?: string }
export interface ReceiptItem { plu_name?: string; quantity?: number; unit_price?: number; total_price?: number; vat_class?: string; vat_amount?: number }
export interface ReceiptTx {
  transaction_id?: string; client_sale_id?: string; created_at?: string; payment_method?: string; payment_note?: string | null;
  total_amount?: number; discount_amount?: number; vat_total?: number | null; cash_given?: number | null; change_due?: number | null; status?: string;
  sale_items?: ReceiptItem[];
}

const METHOD: Record<string, string> = { cash: 'Cash', card: 'Card', contactless: 'Contactless', transfer: 'Bank transfer', bank_transfer: 'Bank transfer' };

/** The same number on the receipt, the till and at head office, online or not. */
export const receiptNumber = (tx: ReceiptTx) => String(tx.client_sale_id || tx.transaction_id || '').slice(0, 8).toUpperCase();

export function buildReceiptLines(tx: ReceiptTx, store: ReceiptStore, symbol = '£'): ReceiptLine[] {
  const money = (n: unknown) => `${symbol}${Number(n ?? 0).toFixed(2)}`;
  const at = tx.created_at ? new Date(tx.created_at) : new Date();
  const lines: ReceiptLine[] = [{ type: 'title', text: store.name || 'Store' }];
  if (store.address) lines.push({ type: 'center', text: [store.address, store.postcode].filter(Boolean).join(', ') });
  if (store.vat_number) lines.push({ type: 'center', text: `VAT No. ${store.vat_number}` });
  lines.push({ type: 'center', text: `${at.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })} ${at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` });
  lines.push({ type: 'center', text: `Receipt ${receiptNumber(tx)}` });
  if (tx.status === 'void') lines.push({ type: 'title', text: 'VOID' });
  lines.push({ type: 'rule' });
  for (const i of tx.sale_items || []) {
    const qty = Number(i.quantity ?? 0);
    lines.push({ type: 'text', text: i.plu_name || 'Item', value: money(i.total_price ?? qty * Number(i.unit_price ?? 0)) });
    if (!Number.isInteger(qty)) lines.push({ type: 'text', text: `  ${qty.toFixed(3)} kg @ ${money(i.unit_price)}/kg` });
    else if (qty !== 1) lines.push({ type: 'text', text: `  ${qty} @ ${money(i.unit_price)}` });
  }
  lines.push({ type: 'rule' });
  if (Number(tx.discount_amount) > 0) lines.push({ type: 'text', text: 'Cashback used', value: `-${money(tx.discount_amount)}` });
  lines.push({ type: 'bold', text: 'TOTAL', value: money(tx.total_amount) });
  lines.push({ type: 'text', text: METHOD[tx.payment_method || ''] || 'Paid', value: money(tx.cash_given ?? tx.total_amount) });
  if (tx.cash_given != null) lines.push({ type: 'text', text: 'Change', value: money(tx.change_due) });
  if (Number(tx.vat_total) > 0) lines.push({ type: 'text', text: 'Includes VAT at 20%', value: money(tx.vat_total) });
  lines.push({ type: 'rule' }, { type: 'center', text: 'Thank you for your custom!' });
  return lines;
}
