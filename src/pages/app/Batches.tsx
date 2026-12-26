import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { localToday } from '../../lib/math';
import { useAppStore } from '../../store/appStore';
import Modal from '../../components/UI/Modal';

const day = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const daysLeft = (d: string) => Math.round((Date.parse(`${d}T12:00:00`) - Date.parse(`${localToday()}T12:00:00`)) / 86_400_000);

/** What came in, from whom, and when it must be used. Finds who to call in a recall. */
export default function Batches() {
  const { stores, fetchStores, suppliers, fetchSuppliers, plusItems, fetchPlus, addToast } = useAppStore();
  const [storeId, setStoreId] = useState(''); const [status, setStatus] = useState('open'); const [q, setQ] = useState('');
  const [rows, setRows] = useState<any[] | null>(null);
  const [trace, setTrace] = useState<{ batch: any; data: any } | null>(null);
  const [adding, setAdding] = useState<Record<string, string> | null>(null);
  const load = useCallback(async () => { const r = await apiFetch(`/api/batches?status=${status}${storeId ? `&store_id=${storeId}` : ''}`); setRows(r.ok ? await r.json() : []); }, [status, storeId]);
  useEffect(() => { void fetchStores(); void fetchSuppliers(); void fetchPlus(); }, [fetchStores, fetchSuppliers, fetchPlus]);
  useEffect(() => { void load(); }, [load]);

  const send = async (path: string, method: string, body: object) => {
    const r = await apiFetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) { addToast('error', (await r.json()).error || 'Not saved'); return false; }
    await load(); return true;
  };
  const withdraw = async (b: any) => { const note = window.prompt(`Withdraw ${b.plu?.name}, batch ${b.batch_code}? Type the reason. Stop selling it and remove it from display.`); if (note?.trim()) await send(`/api/batches/${b.batch_id}`, 'PUT', { status: 'withdrawn', note: note.trim() }); };
  const openTrace = async (batch: any) => { const r = await apiFetch(`/api/batches/${batch.batch_id}/trace`); const data = await r.json(); if (r.ok) setTrace({ batch, data }); else addToast('error', data.error || 'Could not trace this batch'); };
  const shown = (rows || []).filter((b) => `${b.plu?.name} ${b.batch_code} ${b.suppliers?.name}`.toLowerCase().includes(q.toLowerCase()));
  const field = (k: string) => ({ value: adding?.[k] ?? '', onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setAdding({ ...adding, [k]: e.target.value }), className: 'form-input', style: { width: '100%' } });

  return (
    <div className="page-content">
      <div className="page-header"><div><h1>Batches</h1><p style={{ color: 'var(--text-muted)' }}>Staff add a batch number and use-by date when they receive a delivery in Goods In.</p></div>
        <button className="btn btn-primary" onClick={() => setAdding({ store_id: stores[0]?.store_id || '' })}>Add Batch</button></div>
      <div className="filter-bar" style={{ marginBottom: '16px', flexWrap: 'wrap' }}>
        <div className="filter-group"><label className="filter-label" htmlFor="b-s">Store</label><select id="b-s" className="form-select" value={storeId} onChange={(e) => setStoreId(e.target.value)}><option value="">All stores</option>{stores.map((s) => <option key={s.store_id} value={s.store_id}>{s.name}</option>)}</select></div>
        <div className="filter-group"><label className="filter-label" htmlFor="b-t">Show</label><select id="b-t" className="form-select" value={status} onChange={(e) => setStatus(e.target.value)}><option value="open">On sale</option><option value="finished">Finished</option><option value="withdrawn">Withdrawn</option></select></div>
        <div className="filter-group filter-search"><label className="filter-label" htmlFor="b-q">Search</label><input id="b-q" className="form-input" placeholder="Product, batch or supplier" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      </div>
      {!rows ? <div className="spinner" /> : shown.length === 0 ? <div className="card" style={{ padding: '32px', textAlign: 'center' }}>No batches here.</div> : (
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}><table className="data-table">
          <thead><tr><th>Product</th><th>Batch</th><th>Supplier</th><th>Store</th><th>Received</th><th>Amount</th><th>Use by</th><th /></tr></thead>
          <tbody>{shown.map((b) => { const left = b.use_by && b.status === 'open' ? daysLeft(b.use_by) : null; return (
            <tr key={b.batch_id}><td>{b.plu?.name}</td><td style={{ fontFamily: 'monospace' }}>{b.batch_code}</td><td>{b.suppliers?.name || '—'}</td><td>{b.stores?.name}</td><td>{day(b.received_at)}</td><td>{Number(b.quantity)}{b.plu?.uses_scale ? ' kg' : ''}</td>
              <td>{day(b.use_by)} {left !== null && left <= 2 && <span className={`badge ${left < 0 ? 'badge-danger' : 'badge-warning'}`}>{left < 0 ? 'Past date' : left === 0 ? 'Today' : `${left} ${left === 1 ? 'day' : 'days'}`}</span>}</td>
              <td><div style={{ display: 'flex', gap: '6px' }}><button className="btn btn-sm btn-ghost" onClick={() => openTrace(b)}>Trace</button>{b.status === 'open' && <><button className="btn btn-sm btn-ghost" onClick={() => send(`/api/batches/${b.batch_id}`, 'PUT', { status: 'finished' })}>Finished</button><button className="btn btn-sm btn-danger" onClick={() => withdraw(b)}>Withdraw</button></>}</div></td></tr>); })}</tbody>
        </table></div>)}
      {trace && <Modal isOpen onClose={() => setTrace(null)} title={`Trace: ${trace.batch.plu?.name}, ${trace.batch.batch_code}`}>
        <p>{trace.data.sales} sales ({trace.data.quantity}{trace.batch.plu?.uses_scale ? ' kg' : ' items'}) of this product in {trace.batch.stores?.name} between {day(trace.data.from)} and {day(trace.data.until)}.</p>
        <p style={{ margin: '10px 0', fontSize: '0.85rem', color: 'var(--text-muted)' }}>The till does not record which batch each customer took. If other batches were on sale in the same days, some of these sales were from those.</p>
        {trace.batch.note && <p>Note: {trace.batch.note}</p>}
        <h4 style={{ margin: '12px 0 6px' }}>Loyalty customers to contact</h4>
        {trace.data.customers.length === 0 ? <p>None used a loyalty card.</p> : <table className="data-table"><tbody>{trace.data.customers.map((c: any) => <tr key={`${c.customer_name}${c.phone}`}><td>{c.customer_name}</td><td>{c.phone || '—'}</td><td>{c.email || '—'}</td></tr>)}</tbody></table>}
      </Modal>}
      {adding && <Modal isOpen onClose={() => setAdding(null)} title="Add Batch">
        <form style={{ display: 'grid', gap: '12px' }} onSubmit={async (e) => { e.preventDefault(); if (await send('/api/batches', 'POST', adding)) setAdding(null); }}>
          <label><span className="form-label">Store</span><select required {...field('store_id')}>{stores.map((s) => <option key={s.store_id} value={s.store_id}>{s.name}</option>)}</select></label>
          <label><span className="form-label">Product</span><select required {...field('plu_id')}><option value="">Choose…</option>{plusItems.map((p) => <option key={p.plu_id} value={p.plu_id}>{p.name}</option>)}</select></label>
          <label><span className="form-label">Supplier</span><select {...field('supplier_id')}><option value="">Not known</option>{suppliers.map((s) => <option key={s.supplier_id} value={s.supplier_id}>{s.name}</option>)}</select></label>
          <label><span className="form-label">Batch number</span><input required maxLength={80} {...field('batch_code')} /></label>
          <label><span className="form-label">Use by</span><input type="date" {...field('use_by')} /></label>
          <label><span className="form-label">Amount received</span><input type="number" required min="0.001" step="0.001" {...field('quantity')} /></label>
          <button className="btn btn-primary">Save Batch</button>
        </form></Modal>}
    </div>
  );
}
