import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiFetch } from '../../lib/api';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Never');

/** Every company on one page, those needing help first. */
export default function AdminHealth() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<any[] | null>(null);
  const [errors, setErrors] = useState<any[]>([]);
  const [checks, setChecks] = useState<Array<{ name: string; ok: boolean | null; fix: string }>>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void apiFetch('/api/admin/health').then(async (r) => { if (r.ok) setRows(((await r.json()) as any[]).sort((a, b) => b.attention.length - a.attention.length)); else setFailed(true); }).catch(() => setFailed(true));
    void apiFetch('/api/admin/checks').then(async (r) => { if (r.ok) setChecks(await r.json()); });
    void apiFetch('/api/admin/errors').then(async (r) => { if (r.ok) setErrors(await r.json()); });
  }, []);
  return (
    <div>
      <div className="page-header"><div><h1>Health</h1><p>Companies that need help are at the top.</p></div></div>
      {failed && <div className="card" role="alert" style={{ padding: '20px' }}>The health check could not be loaded. If you have just updated the system, check that migration 013 has been run in Supabase.</div>}
      {!rows && !failed && <div className="spinner" />}
      {rows && <div className="card" style={{ padding: 0, overflowX: 'auto', marginBottom: '24px' }}><table className="data-table">
        <thead><tr><th>Company</th><th>Needs attention</th><th>Tills</th><th>Sales, 7 days</th><th>Last sale</th><th>Plan</th></tr></thead>
        <tbody>{rows.map((h) => <tr key={h.tenant_id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/admin/tenants/${h.tenant_id}`)}>
          <td style={{ fontWeight: 600 }}>{h.name}</td><td>{h.attention.length ? <ul style={{ margin: 0, paddingLeft: '18px' }}>{h.attention.map((a: string) => <li key={a}>{a}</li>)}</ul> : <span className="badge badge-success">All good</span>}</td>
          <td>{h.tills.length}</td><td>{h.sales7 ?? '—'}</td><td>{when(h.last_sale ?? null)}</td><td>{h.plan || '—'}{h.trial_ends ? ' (trial)' : ''}</td></tr>)}</tbody></table></div>}
      {checks.length > 0 && <section className="card" style={{ padding: '20px', marginBottom: '24px' }}>
        <h2 style={{ fontSize: '1.2rem', marginBottom: '8px' }}>System set-up</h2>
        {checks.map((c) => <div key={c.name} style={{ padding: '10px 0', borderTop: '1px solid var(--border-light)' }}>
          <span className={`badge ${c.ok ? 'badge-success' : 'badge-warning'}`} style={{ marginRight: '10px' }}>{c.ok ? 'Done' : c.ok === null ? 'Not checked' : 'To do'}</span><strong>{c.name}</strong>
          {!c.ok && <p style={{ marginTop: '6px', fontSize: '0.9rem', color: 'var(--text-muted)' }}>{c.fix}</p>}</div>)}
      </section>}
      <h2 style={{ fontSize: '1.2rem', margin: '0 0 12px' }}>Server errors, last 60 days</h2>
      {errors.length === 0 ? <div className="card" style={{ padding: '20px' }}>No errors recorded.</div> : <div className="card" style={{ padding: 0, overflowX: 'auto' }}><table className="data-table">
        <thead><tr><th>Last seen</th><th>Company</th><th>Where</th><th>Error</th><th>Times</th></tr></thead>
        <tbody>{errors.map((e) => <tr key={e.id}><td>{when(e.last_at)}</td><td>{e.company || '—'}</td><td style={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>{e.route}</td><td>{e.message}</td><td>{e.times}</td></tr>)}</tbody></table></div>}
    </div>
  );
}
