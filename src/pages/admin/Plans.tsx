import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { useAuthStore } from '../../store/authStore';
import Modal from '../../components/UI/Modal';
import type { TenantPlan } from '../../types';

type Draft = { plan_id?: string; name: string; description: string; price: string; max_stores: string; max_users: string; trial_days: string; is_active: boolean };
const cap = (n: number, one: string) => (n >= 999 ? `Unlimited ${one}s` : `Up to ${n} ${one}${n === 1 ? '' : 's'}`);

export default function AdminPlans() {
  const owner = useAuthStore((s) => s.userType) === 'super_admin';
  const [plans, setPlans] = useState<TenantPlan[] | null>(null);
  const [d, setD] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => { const r = await apiFetch('/api/admin/plans'); setPlans(r.ok ? await r.json() : []); }, []);
  useEffect(() => { void load(); }, [load]);
  const edit = (p?: TenantPlan) => { setError(null); setD(p ? { plan_id: p.plan_id, name: p.name, description: p.description || '', price: String(p.price), max_stores: String(p.max_stores), max_users: String(p.max_users), trial_days: String(p.trial_days ?? 30), is_active: p.is_active } : { name: '', description: '', price: '', max_stores: '1', max_users: '5', trial_days: '30', is_active: true }); };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await apiFetch('/api/admin/plans', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
    if (!r.ok) return setError((await r.json()).error || 'Not saved');
    setD(null); void load();
  };
  const num = (k: 'price' | 'max_stores' | 'max_users' | 'trial_days', label: string, step = '1') => <label><span className="form-label">{label}</span><input className="form-input" style={{ width: '100%' }} type="number" min="0" step={step} required value={d![k]} onChange={(e) => setD({ ...d!, [k]: e.target.value })} /></label>;
  return (
    <div>
      <div className="page-header"><div><h1>Plans</h1><p>Store and user limits apply as soon as you save. Companies already over a limit keep what they have but cannot add more.</p></div>{owner && <button className="btn btn-primary" onClick={() => edit()}>Add Plan</button>}</div>
      {!plans ? <div className="spinner" /> : <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '16px' }}>
        {plans.map((p) => <div className="card" key={p.plan_id} style={{ padding: '24px', opacity: p.is_active ? 1 : 0.6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}><h3>{p.name}</h3>{!p.is_active && <span className="badge badge-secondary">Hidden</span>}</div>
          <div style={{ fontSize: '1.6rem', fontWeight: 700, margin: '8px 0' }}>£{Number(p.price).toFixed(2)}<span style={{ fontSize: '0.85rem', fontWeight: 400, color: 'var(--text-muted)' }}> a month</span></div>
          {p.description && <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>{p.description}</p>}
          <ul style={{ margin: '12px 0', paddingLeft: '18px', fontSize: '0.9rem' }}><li>{cap(p.max_stores, 'store')}</li><li>{cap(p.max_users, 'user')}</li><li>{p.trial_days ? `${p.trial_days}-day trial` : 'No trial'}</li></ul>
          {owner && <button className="btn btn-ghost btn-sm" onClick={() => edit(p)}>Edit</button>}
        </div>)}</div>}
      {d && <Modal isOpen onClose={() => setD(null)} title={d.plan_id ? `Edit ${d.name}` : 'Add Plan'}>
        <form onSubmit={save} style={{ display: 'grid', gap: '12px' }}>
          <label><span className="form-label">Name</span><input className="form-input" style={{ width: '100%' }} required value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} /></label>
          <label><span className="form-label">Description</span><input className="form-input" style={{ width: '100%' }} value={d.description} onChange={(e) => setD({ ...d, description: e.target.value })} /></label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>{num('price', 'Price a month (£)', '0.01')}{num('trial_days', 'Trial days')}{num('max_stores', 'Stores (999 is unlimited)')}{num('max_users', 'Users (999 is unlimited)')}</div>
          <label style={{ display: 'flex', gap: '8px' }}><input type="checkbox" checked={d.is_active} onChange={(e) => setD({ ...d, is_active: e.target.checked })} />Can be chosen for new companies</label>
          {error && <p role="alert" style={{ color: 'var(--error)' }}>{error}</p>}
          <button className="btn btn-primary">Save Plan</button>
        </form></Modal>}
    </div>
  );
}
