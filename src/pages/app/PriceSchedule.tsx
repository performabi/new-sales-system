import { useCallback, useEffect, useState } from 'react';
import Modal from '../../components/UI/Modal';
import { apiFetch } from '../../lib/api';
import { formatCurrency } from '../../lib/formatCurrency';
import type { Plu, Store } from '../../types';

interface Change { id: string; plu_id: string; payload: Record<string, number>; scheduled_at: string; created_by: string | null }

/** Set a price now that goes live later, on every till, even one that is offline at the time. */
export default function PriceSchedule({ plu, stores, onClose }: { plu: Plu; stores: Store[]; onClose: () => void }) {
  const [list, setList] = useState<Change[]>([]);
  const [field, setField] = useState('headoffice_price');
  const [price, setPrice] = useState('');
  const [at, setAt] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await apiFetch('/api/plu_scheduled_changes');
    if (r.ok) setList((await r.json()).filter((c: Change) => c.plu_id === plu.plu_id));
  }, [plu.plu_id]);
  useEffect(() => { void load(); }, [load]);

  const label = (k: string) => (k === 'headoffice_price' ? 'Head office price' : stores.find((s) => `store_${s.store_number}` === k)?.name || k);
  const add = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    const r = await apiFetch('/api/plu_scheduled_changes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plu_id: plu.plu_id, payload: { [field]: price }, scheduled_at: new Date(at).toISOString() }) });
    if (!r.ok) return setError((await r.json()).error);
    setPrice(''); void load();
  };
  const remove = async (id: string) => { await apiFetch(`/api/plu_scheduled_changes/${id}`, { method: 'DELETE' }); void load(); };

  return (
    <Modal isOpen onClose={onClose} title={`Schedule a price: ${plu.name}`}>
      <form onSubmit={add} style={{ display: 'grid', gap: '12px', marginBottom: '20px' }}>
        <div className="form-group" style={{ margin: 0 }}><label className="form-label" htmlFor="ps-field">Price to change</label>
          <select id="ps-field" className="form-input" value={field} onChange={(e) => setField(e.target.value)}>
            <option value="headoffice_price">Head office price</option>
            {stores.filter((s) => /^00[1-9]$/.test(s.store_number || '')).map((s) => <option key={s.store_id} value={`store_${s.store_number}`}>{s.name}</option>)}
          </select></div>
        <div className="form-group" style={{ margin: 0 }}><label className="form-label" htmlFor="ps-price">New price</label>
          <input id="ps-price" className="form-input" type="number" min="0" step="0.01" required value={price} onChange={(e) => setPrice(e.target.value)} /></div>
        <div className="form-group" style={{ margin: 0 }}><label className="form-label" htmlFor="ps-at">Goes live</label>
          <input id="ps-at" className="form-input" type="datetime-local" required value={at} onChange={(e) => setAt(e.target.value)} /></div>
        {error && <p role="alert" style={{ color: 'var(--error)' }}>{error}</p>}
        <button className="btn btn-primary">Schedule Price</button>
      </form>
      <h3 style={{ fontSize: '1rem', marginBottom: '8px' }}>Waiting to go live</h3>
      {list.length === 0 ? <p style={{ color: 'var(--text-muted)' }}>Nothing scheduled for this product.</p> : list.map((c) => (
        <div key={c.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderTop: '1px solid var(--border-light)' }}>
          <span>{Object.entries(c.payload).map(([k, v]) => `${label(k)} ${formatCurrency(Number(v))}`).join(', ')}<br />
            <small style={{ color: 'var(--text-muted)' }}>{new Date(c.scheduled_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</small></span>
          <button className="btn btn-sm btn-ghost" onClick={() => remove(c.id)}>Cancel</button>
        </div>
      ))}
    </Modal>
  );
}
