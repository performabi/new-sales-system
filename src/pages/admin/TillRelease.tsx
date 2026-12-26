import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { useAuthStore } from '../../store/authStore';

const EMPTY = { version: '', url: '', sha512: '', notes: '' };

/** Offers a new till version to every installed till. Staff choose when to install it. */
export default function TillRelease() {
  const owner = useAuthStore((s) => s.userType) === 'super_admin';
  const [live, setLive] = useState<typeof EMPTY | null>(null);
  const [f, setF] = useState(EMPTY); const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => { const r = await apiFetch('/api/admin/till-release'); if (r.ok) setLive(await r.json()); }, []);
  useEffect(() => { void load(); }, [load]);
  const send = async (body: object, done: string) => {
    const r = await apiFetch('/api/admin/till-release', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) return setMsg(`Error: ${(await r.json()).error}`);
    setMsg(done); setF(EMPTY); void load();
  };
  return (
    <section className="card" style={{ padding: '24px', marginTop: '24px' }}>
      <h2 style={{ fontSize: '1.2rem' }}>Till Updates</h2>
      <p style={{ color: 'var(--text-muted)', margin: '6px 0 16px' }}>{live ? `Version ${live.version} is offered to every till that has an older one.` : 'No update is being offered.'} Tills check the file against its checksum and refuse anything else.</p>
      {owner && <form style={{ display: 'grid', gap: '12px', maxWidth: '640px' }} onSubmit={(e) => { e.preventDefault(); if (window.confirm(`Offer version ${f.version} to every till in every company?`)) void send(f, `Version ${f.version} is now offered to tills`); }}>
        <label><span className="form-label">Version</span><input className="form-input" required placeholder="1.2.0" value={f.version} onChange={(e) => setF({ ...f, version: e.target.value })} /></label>
        <label><span className="form-label">Download link</span><input className="form-input" style={{ width: '100%' }} required type="url" placeholder="https://" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></label>
        <label><span className="form-label">Checksum (printed when the installer is built)</span><textarea className="form-input" style={{ width: '100%', fontFamily: 'monospace' }} rows={3} required value={f.sha512} onChange={(e) => setF({ ...f, sha512: e.target.value.trim() })} /></label>
        <div style={{ display: 'flex', gap: '8px' }}><button className="btn btn-primary">Offer Update</button>{live && <button type="button" className="btn btn-ghost" onClick={() => send({}, 'The update is no longer offered')}>Stop Offering {live.version}</button>}</div>
      </form>}
      {msg && <p role="status" style={{ marginTop: '12px', color: msg.startsWith('Error') ? 'var(--error)' : 'var(--success)' }}>{msg}</p>}
    </section>
  );
}
