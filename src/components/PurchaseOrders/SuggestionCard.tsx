import { formatCurrency } from '../../lib/formatCurrency';
import type { SuggestedPO, SuggestionItem } from '../../types';
import { findItem, lineCost, type Line } from '../../lib/poLines';

const runsOut = (i: SuggestionItem) => (i.days_left === null ? 'No recent sales' : i.days_left <= 0 ? 'Out now' : `${i.days_left} ${i.days_left === 1 ? 'day' : 'days'}`);

/** One supplier's suggested order, changed line by line before it becomes a draft. */
export default function SuggestionCard({ sug, lines, onChange }: { sug: SuggestedPO; lines: Line[]; onChange: (lines: Line[]) => void }) {
  const spare = [...sug.items, ...sug.others].filter((i) => !lines.some((l) => l.plu_id === i.plu_id));
  return (
    <div className="card" role="group" aria-label={`Order for ${sug.supplier_name}`} style={{ marginBottom: '16px', padding: '16px 20px' }}>
      <h4 style={{ marginBottom: '12px', color: 'var(--primary)' }}>{sug.supplier_name}</h4>
      {lines.length === 0 ? <p style={{ color: 'var(--text-muted)' }}>Nothing to order from this supplier. You can still add a product.</p> : (
        <div style={{ overflowX: 'auto' }}>
          <table className="data-table">
            <thead><tr>
              <th>Product</th><th title="Sold in the period shown">Qty Sold</th><th>In Stock</th><th>On Order</th>
              <th title="How long stock and open orders will last">Lasts</th><th title="Average days between deliveries, plus the supplier lead time">Delivered / Lead</th>
              <th>Order Qty</th><th>Cost</th><th></th>
            </tr></thead>
            <tbody>
              {lines.map((l) => {
                const i = findItem(sug, l.plu_id)!;
                return (
                  <tr key={l.plu_id}>
                    <td>{i.plu_name}<div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontFamily: 'monospace' }}>{i.plu_number}{i.supplier_sku ? ` · ${i.supplier_sku}` : ''}</div></td>
                    <td>{i.sold_qty}<div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{i.avg_daily_sales} a day, {i.sold_days} days</div></td>
                    <td>{i.in_stock}</td>
                    <td>{i.on_order}</td>
                    <td style={{ color: i.days_left !== null && i.days_left <= i.lead_time_days ? 'var(--error)' : undefined, fontWeight: 600 }}>{runsOut(i)}</td>
                    <td>{i.deliveries >= 2 ? `Every ${i.every_days} days` : `Weekly (assumed)`}<div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Lead {i.lead_time_days} days</div></td>
                    <td><input type="number" min="0" step="any" className="form-input" style={{ width: '90px', padding: '4px 8px' }} aria-label={`Order quantity of ${i.plu_name}`} value={l.qty} onChange={(e) => onChange(lines.map((x) => (x.plu_id === l.plu_id ? { ...x, qty: e.target.value } : x)))} /></td>
                    <td style={{ fontFamily: 'monospace' }}>{formatCurrency(i.cost_price * (Number(l.qty) || 0))}</td>
                    <td><button type="button" className="btn btn-ghost btn-sm" style={{ color: 'var(--error)' }} aria-label={`Remove ${i.plu_name}`} onClick={() => onChange(lines.filter((x) => x.plu_id !== l.plu_id))}>✕</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginTop: '12px' }}>
        <select className="form-select" style={{ maxWidth: '420px' }} aria-label={`Add a product from ${sug.supplier_name}`} value="" disabled={!spare.length}
          onChange={(e) => { const i = findItem(sug, e.target.value); if (i) onChange([...lines, { plu_id: i.plu_id, qty: String(i.suggested_qty || 1) }]); }}>
          <option value="">+ Add a product…</option>
          {spare.map((i) => <option key={i.plu_id} value={i.plu_id}>{i.plu_name} (sold {i.sold_qty}, in stock {i.in_stock}, on order {i.on_order})</option>)}
        </select>
        <strong>Supplier total: {formatCurrency(lineCost(sug, lines))}</strong>
      </div>
    </div>
  );
}
