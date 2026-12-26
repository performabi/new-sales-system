// The order as the supplier sees it. Sales and stock figures are deliberately left out.
import { formatCurrency } from './formatCurrency';
import type { PurchaseOrder, Supplier } from '../types';

const safe = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const lines = (...parts: unknown[]) => parts.filter(Boolean).map(safe).join('<br>');
const date = (v: string) => new Date(v).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

export function purchaseOrderHtml(po: PurchaseOrder, supplier: Supplier | undefined, company: string): string {
  const store = po.stores;
  const bank = supplier?.bank_details;
  const rows = (po.purchase_order_items || []).map((i: any) => `
    <tr><td>${safe(i.plu?.plu_number || '')}</td><td>${safe(i.plu?.name || 'Item')}</td><td class="n">${safe(Number(i.quantity_ordered))}</td>
    <td class="n">${safe(formatCurrency(i.cost_price_at_order))}</td><td class="n">${safe(formatCurrency(Number(i.cost_price_at_order) * Number(i.quantity_ordered)))}</td></tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Purchase Order ${safe(po.po_number)}</title><style>
    body { font-family: sans-serif; color: #222; padding: 20px; line-height: 1.45; }
    table { width: 100%; border-collapse: collapse; margin-top: 24px; }
    th { background: #f2f2f2; text-align: left; padding: 8px; border-bottom: 2px solid #ccc; }
    td { padding: 8px; border-bottom: 1px solid #ddd; } .n { text-align: right; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-top: 20px; } p { margin: 4px 0; }
  </style></head><body>
    <div style="display:flex;justify-content:space-between;border-bottom:3px solid #222;padding-bottom:10px">
      <div><h1 style="margin:0;font-size:28px">PURCHASE ORDER</h1><p><strong>${safe(company)}</strong></p></div>
      <div style="text-align:right"><h3 style="margin:0">Order No: ${safe(po.po_number)}</h3><p>Date: ${date(po.created_at)}</p>
      ${po.expected_delivery_date ? `<p>Deliver by: ${date(po.expected_delivery_date)}</p>` : ''}${po.status === 'draft' ? '<p><strong>DRAFT</strong></p>' : ''}</div>
    </div>
    <div class="two">
      <div><strong>Supplier:</strong><p>${lines(supplier?.name || po.suppliers?.name, supplier?.address, supplier?.contact_email && `Email: ${supplier.contact_email}`, supplier?.phone && `Phone: ${supplier.phone}`, supplier?.vat_number && `VAT Reg: ${supplier.vat_number}`, supplier?.company_reg_number && `Company Reg: ${supplier.company_reg_number}`)}</p></div>
      <div><strong>Deliver To:</strong><p>${lines(store?.name, store?.address, store?.postcode, store?.vat_number && `VAT Reg: ${store.vat_number}`)}</p></div>
    </div>
    <table><thead><tr><th>Code</th><th>Description</th><th class="n">Qty</th><th class="n">Unit Cost</th><th class="n">Total</th></tr></thead><tbody>${rows}</tbody></table>
    <div style="margin-top:20px;display:flex;justify-content:space-between;align-items:flex-start">
      <div>${bank?.bank_name ? `<div style="font-size:12px;color:#555;border:1px solid #ddd;padding:10px;border-radius:4px"><strong>Remittance Details:</strong><br>${lines(`Bank: ${bank.bank_name}`, bank.sort_code && `Sort Code: ${bank.sort_code}`, bank.account_number && `Account Number: ${bank.account_number}`)}</div>` : ''}</div>
      <div style="font-size:18px;font-weight:bold;border-top:2px solid #222;padding-top:8px;min-width:220px;text-align:right">TOTAL: ${safe(formatCurrency(po.total_cost))}</div>
    </div>
  </body></html>`;
}
