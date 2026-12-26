import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';

/** Everything the Performa BI team has done. It can be added to but not edited. */
export default function AdminActivity() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => { void apiFetch('/api/admin/audit').then(async (r) => setRows(r.ok ? await r.json() : [])); }, []);
  const shown = (rows || []).filter((r) => `${r.actor_name} ${r.action} ${r.tenants?.name} ${r.detail}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div>
      <div className="page-header"><div><h1>Activity</h1><p>The last 300 actions by your team, including changes made through support access.</p></div></div>
      <input className="form-input" style={{ maxWidth: '360px', marginBottom: '16px' }} placeholder="Search person, company or action" aria-label="Search activity" value={q} onChange={(e) => setQ(e.target.value)} />
      {!rows ? <div className="spinner" /> : shown.length === 0 ? <div className="card" style={{ padding: '24px' }}>Nothing to show.</div> : (
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}><table className="data-table"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Company</th><th>Detail</th></tr></thead>
          <tbody>{shown.map((r) => <tr key={r.id}><td style={{ whiteSpace: 'nowrap' }}>{new Date(r.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td><td>{r.actor_name}</td><td>{r.action}</td><td>{r.tenants?.name || '—'}</td><td>{r.detail || '—'}</td></tr>)}</tbody></table></div>)}
    </div>
  );
}
