import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { formatCurrency } from '../../lib/formatCurrency';
import { useAppStore } from '../../store/appStore';
import Modal from '../../components/UI/Modal';

const at = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const tone = (d: number) => (d === 0 ? 'badge-success' : Math.abs(d) < 5 ? 'badge-warning' : 'badge-danger');
const Line = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--border-light)', fontWeight: strong ? 700 : 400 }}><span>{label}</span><span>{value}</span></div>;

/** Every cash-up from every till, newest first. */
export default function CashUps() {
  const { stores, fetchStores } = useAppStore();
  const [storeId, setStoreId] = useState('');
  const [rows, setRows] = useState<any[] | null>(null);
  const [open, setOpen] = useState<any>(null);
  useEffect(() => { void fetchStores(); }, [fetchStores]);
  useEffect(() => { void apiFetch(`/api/cash-ups${storeId ? `?store_id=${storeId}` : ''}`).then(async (r) => setRows(r.ok ? await r.json() : [])); }, [storeId]);
  const f = open?.figures || {};
  return (
    <div className="page-content">
      <div className="page-header"><div><h1>Cash-ups</h1><p style={{ color: 'var(--text-muted)' }}>What each till counted at the end of the day, and how it compared with its sales.</p></div></div>
      <div className="form-group" style={{ maxWidth: '300px' }}><label className="form-label" htmlFor="cu-store">Store</label>
        <select id="cu-store" className="form-input" value={storeId} onChange={(e) => setStoreId(e.target.value)}><option value="">All stores</option>{stores.map((s) => <option key={s.store_id} value={s.store_id}>{s.name}</option>)}</select></div>
      {!rows ? <div className="spinner" /> : rows.length === 0 ? <div className="card" style={{ padding: '32px', textAlign: 'center' }}>No cash-ups yet. Staff close one from Cash-up on the till.</div> : (
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}><table className="data-table">
          <thead><tr><th>Closed</th><th>Store</th><th>Till</th><th>By</th><th>Net sales</th><th>Expected cash</th><th>Counted</th><th>Difference</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.cash_up_id} style={{ cursor: 'pointer' }} onClick={() => setOpen(r)}><td>{at(r.closed_at)}</td><td>{r.stores?.name}</td><td>{r.till_name || 'Browser till'}</td><td>{r.closed_by_name}</td><td>{formatCurrency(r.figures?.net_sales)}</td><td>{formatCurrency(r.expected_cash)}</td><td>{formatCurrency(r.counted_cash)}</td><td><span className={`badge ${tone(Number(r.difference))}`}>{Number(r.difference) === 0 ? 'Exact' : formatCurrency(r.difference)}</span></td></tr>)}</tbody>
        </table></div>)}
      {open && <Modal isOpen onClose={() => setOpen(null)} title={`${open.stores?.name}, ${at(open.closed_at)}`}>
        <Line label={`${f.sales_count} sales, ${f.refund_count} refunds, ${f.void_count} voids`} value={formatCurrency(f.net_sales)} strong />
        <Line label="Card" value={formatCurrency(f.card)} /><Line label="Bank transfer" value={formatCurrency(f.transfer)} /><Line label="VAT included" value={formatCurrency(f.vat)} />
        <div style={{ height: '14px' }} /><Line label="Float at start" value={formatCurrency(open.float_start)} /><Line label="Cash sales, less cash refunds" value={formatCurrency(f.cash)} />
        {Number(f.late_voids) > 0 && <Line label="Earlier sales voided since" value={formatCurrency(-f.late_voids)} />}
        {(f.movements || []).map((m: any, i: number) => <Line key={i} label={`${m.reason} (${m.by})`} value={formatCurrency(m.amount)} />)}
        <Line label="Expected" value={formatCurrency(open.expected_cash)} strong /><Line label="Counted" value={formatCurrency(open.counted_cash)} strong /><Line label="Difference" value={formatCurrency(open.difference)} strong />
        <Line label="Left in the drawer" value={formatCurrency(open.float_left)} /><Line label="To bank" value={formatCurrency(open.counted_cash - open.float_left)} />
        {open.note && <p style={{ marginTop: '12px' }}>Note: {open.note}</p>}
      </Modal>}
    </div>
  );
}
