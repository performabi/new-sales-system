import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiFetch } from '../../lib/api';
import { useAuthStore } from '../../store/authStore';
import Modal from '../../components/UI/Modal';
import type { Tenant } from '../../types';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Never');
const json = async (path: string, method = 'GET', body?: object) => {
  const r = await apiFetch(path, body ? { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'That did not work');
  return j;
};
const Fact = ({ n, label }: { n: React.ReactNode; label: string }) => <div style={{ minWidth: '110px' }}><div style={{ fontSize: '1.5rem', fontWeight: 700 }}>{n}</div><div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{label}</div></div>;

/** Health, support access, backups and demo data for one company. */
export default function CompanyTools({ tenant }: { tenant: Tenant }) {
  const navigate = useNavigate();
  const owner = useAuthStore((s) => s.userType) === 'super_admin';
  const setSupport = useAuthStore((s) => s.setSupport);
  const [h, setH] = useState<any>(null);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState<{ what: 'demo' | 'clear' | 'restore'; text: string; file?: any } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const base = `/api/admin/tenants/${tenant.tenant_id}`;

  const load = useCallback(async () => { try { setH(await json(`${base}/health`)); } catch (e) { setH({ reachable: false, tills: [], attention: [(e as Error).message] }); } }, [base]);
  useEffect(() => { void load(); }, [load]);
  const run = async (label: string, fn: () => Promise<string | void>) => { setBusy(label); setMsg(null); try { const t = await fn(); if (t) setMsg(t); } catch (e) { setMsg(`Error: ${(e as Error).message}`); } finally { setBusy(null); } };

  const openSupport = (e: React.FormEvent) => {
    e.preventDefault();
    void run('Opening…', async () => { const s = await json('/api/admin/support/start', 'POST', { tenant_id: tenant.tenant_id, reason }); setSupport(s); navigate(`/app/${s.slug}/dashboard`); });
  };
  const backup = () => run('Preparing backup…', async () => {
    const m = await json(`${base}/backup`); const data: Record<string, any[]> = {};
    for (const t of m.tables) { data[t] = []; for (let from: number | null = 0; from !== null;) { const p: any = await json(`${base}/backup?table=${t}&from=${from}`); data[t].push(...p.rows); from = p.next; } setBusy(`Preparing backup… ${t.replace(/_/g, ' ')}`); }
    const url = URL.createObjectURL(new Blob([JSON.stringify({ ...m, data })], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `${tenant.slug}-backup-${m.at.slice(0, 10)}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return `Backup saved with ${data.sales_transactions.length} sales and ${data.plu.length} products. It holds customer details, so keep it somewhere safe.`;
  });
  const pickRestore = async (file?: File) => {
    if (!file) return;
    try { const f = JSON.parse(await file.text()); if (f.format !== 1 || !f.data) throw new Error(); setConfirm({ what: 'restore', text: '', file: f }); } catch { setMsg('Error: That file is not a backup from this system'); }
  };
  const go = () => {
    const c = confirm!; setConfirm(null);
    if (c.what !== 'restore') return run(c.what === 'demo' ? 'Loading demo data…' : 'Clearing…', async () => { const r = await json(`${base}/demo`, 'POST', { confirm: c.text, clear: c.what === 'clear' }); await load(); return c.what === 'demo' ? `Demo data is ready, with ${r.sales} sales over the last 30 days` : 'All sales, cash-ups, orders, batches and shifts were cleared'; });
    return run('Restoring…', async () => {
      const { tables } = await json(`${base}/restore`, 'POST', { confirm: c.text, from: `${c.file.company}, ${c.file.at}` });
      for (const t of tables) { const rows = c.file.data[t] || []; for (let i = 0; i < rows.length; i += 200) { setBusy(`Restoring… ${t.replace(/_/g, ' ')}`); await json(`${base}/restore`, 'POST', { confirm: c.text, table: t, rows: rows.slice(i, i + 200) }); } }
      await load(); return 'Backup restored. Everyone needs a new PIN, because PINs are never put in a backup.';
    });
  };

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', marginBottom: '16px' }}>
        <h2 style={{ fontSize: '1.2rem' }}>Health and Support</h2>
        <button className="btn btn-primary" disabled={!tenant.is_active || !!busy} onClick={() => setAsking(true)}>Open Head Office</button>
      </div>
      {!h ? <div className="spinner" /> : <>
        {h.attention?.length > 0 && <ul style={{ margin: '0 0 16px', padding: '12px 12px 12px 30px', borderRadius: '8px', background: 'rgba(255,200,87,0.18)' }}>{h.attention.map((a: string) => <li key={a}>{a}</li>)}</ul>}
        {h.reachable && <div style={{ display: 'flex', gap: '24px', flexWrap: 'wrap', marginBottom: '20px' }}>
          <Fact n={`${h.stores}${h.limits && h.limits.max_stores < 999 ? ` of ${h.limits.max_stores}` : ''}`} label="Active stores" /><Fact n={`${h.users}${h.limits && h.limits.max_users < 999 ? ` of ${h.limits.max_users}` : ''}`} label="Active users" />
          <Fact n={h.products} label="Products" /><Fact n={h.sales7} label="Sales, last 7 days" /><Fact n={when(h.last_sale)} label="Last sale" />
        </div>}
        {h.tills?.length > 0 && <div style={{ overflowX: 'auto', marginBottom: '20px' }}><table className="data-table"><thead><tr><th>Till</th><th>Last seen</th><th>Last sent sales</th><th>Waiting</th><th>Refused</th><th>Version</th></tr></thead>
          <tbody>{h.tills.map((t: any) => <tr key={t.device_id}><td>{t.name}</td><td>{when(t.last_seen_at)}</td><td>{when(t.last_sync_at)}</td><td>{t.pending_count}</td><td>{t.problem_count}</td><td>{t.app_version || '—'}</td></tr>)}</tbody></table></div>}
        {h.people?.length > 0 && <details style={{ marginBottom: '20px' }}><summary style={{ cursor: 'pointer', fontWeight: 600 }}>{h.people.length} people</summary><div style={{ overflowX: 'auto' }}><table className="data-table"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Store</th><th>PIN</th><th>Status</th></tr></thead>
          <tbody>{h.people.map((p: any) => <tr key={p.user_id}><td>{p.full_name}</td><td>{p.email}</td><td>{p.role.replace('_', ' ')}</td><td>{p.store || 'All'}</td><td>{p.has_pin ? 'Set' : 'Not set'}</td><td>{p.is_active ? 'Active' : 'Inactive'}</td></tr>)}</tbody></table></div></details>}
      </>}
      {owner && <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', borderTop: '1px solid var(--border-light)', paddingTop: '16px' }}>
        <button className="btn btn-ghost" disabled={!!busy} onClick={backup}>Download Backup</button>
        <label className="btn btn-ghost" style={{ cursor: 'pointer' }}>Restore Backup<input type="file" accept=".json" hidden disabled={!!busy} onChange={(e) => { void pickRestore(e.target.files?.[0]); e.target.value = ''; }} /></label>
        {tenant.is_demo && <><button className="btn btn-ghost" disabled={!!busy} onClick={() => setConfirm({ what: 'demo', text: '' })}>Load Demo Data</button><button className="btn btn-ghost" disabled={!!busy} onClick={() => setConfirm({ what: 'clear', text: '' })}>Clear Demo Data</button></>}
      </div>}
      {busy && <p role="status" style={{ marginTop: '12px' }}>{busy}</p>}
      {msg && <p role={msg.startsWith('Error') ? 'alert' : 'status'} style={{ marginTop: '12px', color: msg.startsWith('Error') ? 'var(--error)' : 'var(--success)' }}>{msg}</p>}

      {asking && <Modal isOpen onClose={() => setAsking(false)} title={`Open ${tenant.name}`}>
        <form onSubmit={openSupport} style={{ display: 'grid', gap: '14px' }}>
          <p>{owner ? 'You can view and change everything in their head office' : 'You can view their head office'} for 60 minutes. The company sees your name and reason in its Logbook.</p>
          <label><span className="form-label">Reason</span><input className="form-input" style={{ width: '100%' }} autoFocus required minLength={5} maxLength={200} placeholder="Sam called: prices wrong on the till" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          {msg?.startsWith('Error') && <p role="alert" style={{ color: 'var(--error)' }}>{msg}</p>}
          <button className="btn btn-primary" disabled={!!busy || reason.trim().length < 5}>Open Head Office</button>
        </form></Modal>}
      {confirm && <Modal isOpen onClose={() => setConfirm(null)} title={confirm.what === 'demo' ? 'Load Demo Data' : confirm.what === 'clear' ? 'Clear Demo Data' : 'Restore Backup'}>
        <form onSubmit={(e) => { e.preventDefault(); void go(); }} style={{ display: 'grid', gap: '14px' }}>
          <p>{confirm.what === 'restore' ? `This puts the backup of ${confirm.file.company} from ${when(confirm.file.at)} into ${tenant.name}. It only works while ${tenant.name} has no products or sales.` : `This permanently deletes every sale, cash-up, purchase order, batch and shift in ${tenant.name}${confirm.what === 'demo' ? ', then adds 30 days of made-up ones' : ''}. Products, stores, staff and loyalty cards stay.`}</p>
          <label><span className="form-label">Type {tenant.name} to confirm</span><input className="form-input" style={{ width: '100%' }} autoFocus value={confirm.text} onChange={(e) => setConfirm({ ...confirm, text: e.target.value })} /></label>
          <button className="btn btn-danger" disabled={confirm.text.trim() !== tenant.name}>{confirm.what === 'demo' ? 'Load Demo Data' : confirm.what === 'clear' ? 'Clear Demo Data' : 'Restore Backup'}</button>
        </form></Modal>}
    </div>
  );
}
