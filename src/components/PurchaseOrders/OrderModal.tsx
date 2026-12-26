import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { formatCurrency } from '../../lib/formatCurrency';
import { useAppStore } from '../../store/appStore';
import Modal from '../UI/Modal';
import type { ProductFacts } from '../../types';

interface Row extends ProductFacts { qty: string; cost: string }

/** One order on screen, with sales and stock beside each line. A draft can be changed. */
export default function OrderModal({ poId, onClose, onSaved }: { poId: string; onClose: () => void; onSaved: () => void }) {
  const addToast = useAppStore((s) => s.addToast);
  const [po, setPo] = useState<any>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [products, setProducts] = useState<ProductFacts[]>([]);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    void apiFetch(`/api/purchase-orders/${poId}/details`).then(async (r) => {
      const j = await r.json();
      if (!r.ok) { addToast('error', j.error || 'The order could not be loaded'); return onClose(); }
      setPo(j.po); setProducts(j.products);
      setRows(j.lines.map((l: any) => ({ ...l, qty: String(l.quantity_ordered), cost: String(l.cost_price) })));
    });
    // onClose is a new function on every render of the page
  }, [poId, addToast]); // eslint-disable-line react-hooks/exhaustive-deps

  const draft = po?.status === 'draft';
  const total = rows.reduce((t, r) => t + (Number(r.qty) || 0) * (Number(r.cost) || 0), 0);
  const change = (id: string, part: Partial<Row>) => { setConfirmDelete(false); setRows((all) => all.map((r) => (r.plu_id === id ? { ...r, ...part } : r))); };
  const spare = products.filter((p) => !rows.some((r) => r.plu_id === p.plu_id));
  const days = rows[0]?.sold_days ?? products[0]?.sold_days ?? 28;

  const save = async () => {
    if (!rows.length && !confirmDelete) return setConfirmDelete(true);
    if (rows.some((r) => !(Number(r.qty) > 0))) return addToast('error', 'Each line needs a quantity above 0. Remove the line instead.');
    setSaving(true);
    const r = await apiFetch(`/api/purchase-orders/${poId}/lines`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: rows.map((x) => ({ plu_id: x.plu_id, quantity_ordered: Number(x.qty), cost_price_at_order: Number(x.cost) || 0 })) }) });
    const j = await r.json();
    setSaving(false);
    if (!r.ok) return addToast('error', j.error || 'Not saved');
    addToast('success', j.deleted ? 'Draft order deleted' : 'Order saved');
    onSaved(); onClose();
  };

  return (
    <Modal isOpen onClose={onClose} wide title={po ? `${po.po_number} · ${po.suppliers?.name ?? ''} · ${po.stores?.name ?? ''}` : 'Order'}>
      {!po ? <div className="spinner" /> : (
        <>
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table">
              <thead><tr><th>Product</th><th>Qty Sold ({days}d)</th><th>In Stock</th><th>Order Qty</th><th>Unit Cost</th><th>Total</th>{draft && <th></th>}</tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.plu_id}>
                    <td>{r.plu_name}<div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontFamily: 'monospace' }}>{r.plu_number}</div></td>
                    <td>{r.sold_qty}</td>
                    <td>{r.in_stock}</td>
                    <td>{draft ? <input type="number" min="0" step="any" className="form-input" style={{ width: '90px', padding: '4px 8px' }} aria-label={`Order quantity of ${r.plu_name}`} value={r.qty} onChange={(e) => change(r.plu_id, { qty: e.target.value })} /> : r.qty}</td>
                    <td>{draft ? <input type="number" min="0" step="0.01" className="form-input" style={{ width: '90px', padding: '4px 8px' }} aria-label={`Unit cost of ${r.plu_name}`} value={r.cost} onChange={(e) => change(r.plu_id, { cost: e.target.value })} /> : formatCurrency(Number(r.cost))}</td>
                    <td style={{ fontFamily: 'monospace' }}>{formatCurrency((Number(r.qty) || 0) * (Number(r.cost) || 0))}</td>
                    {draft && <td><button type="button" className="btn btn-ghost btn-sm" style={{ color: 'var(--error)' }} aria-label={`Remove ${r.plu_name}`} onClick={() => setRows((all) => all.filter((x) => x.plu_id !== r.plu_id))}>✕</button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {draft && (
            <select className="form-select" style={{ marginTop: '12px', maxWidth: '420px' }} aria-label="Add a product to this order" value="" disabled={!spare.length}
              onChange={(e) => { const p = spare.find((x) => x.plu_id === e.target.value); if (p) { setConfirmDelete(false); setRows((all) => [...all, { ...p, qty: '1', cost: String(p.cost_price) }]); } }}>
              <option value="">+ Add a product…</option>
              {spare.map((p) => <option key={p.plu_id} value={p.plu_id}>{p.plu_name} (sold {p.sold_qty}, in stock {p.in_stock})</option>)}
            </select>
          )}
          <p style={{ textAlign: 'right', fontSize: '1.1rem', fontWeight: 700, margin: '12px 0' }}>Total: {formatCurrency(total)}</p>
          <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginBottom: '12px' }}>Qty sold and stock are for you only. They are not on the PDF or print.</p>
          {confirmDelete && <p role="alert" style={{ color: 'var(--error)', marginBottom: '12px' }}>There are no lines left, so this draft will be deleted. Press Delete Draft to confirm.</p>}
          <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
            {draft && <button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : rows.length ? 'Save Changes' : 'Delete Draft'}</button>}
          </div>
        </>
      )}
    </Modal>
  );
}
