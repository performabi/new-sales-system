import { useCallback, useEffect, useState } from 'react';
import { useAppStore } from '../../store/appStore';
import { apiFetch } from '../../lib/api';
import Modal from '../../components/UI/Modal';
import type { DeviceConfig, DeviceKind, DeviceProfile } from '../../devices/interfaces';

interface Till { device_id: string; store_id: string; name: string; app_version: string | null; pending_count: number; last_seen_at: string | null; last_sync_at: string | null; revoked_at: string | null }
const KINDS: Array<{ kind: DeviceKind; label: string; help: string }> = [
  { kind: 'scale', label: 'Weighing scale', help: 'Weights appear on the till as soon as the scale is steady.' },
  { kind: 'printer', label: 'Receipt printer', help: 'USB, serial or network. The till asks which when you set it up.' },
  { kind: 'drawer', label: 'Cash drawer', help: 'Opens after each cash sale.' },
  { kind: 'scanner', label: 'Barcode scanner', help: 'Works as soon as it is plugged in.' },
];
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'Never');

export default function DeviceSettings() {
  const { stores, fetchStores, fetchDeviceConfig, updateDeviceConfig, deviceConfig, deviceConfigStoreId, addToast } = useAppStore();
  const [chosen, setChosen] = useState('');
  const storeId = chosen || stores[0]?.store_id || '';
  const [draft, setDraft] = useState<{ storeId: string; config: DeviceConfig } | null>(null);
  const [profiles, setProfiles] = useState<DeviceProfile[]>([]);
  const [tills, setTills] = useState<Till[]>([]);
  const [adding, setAdding] = useState<{ name: string; code?: string; error?: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const loadTills = useCallback(async () => { const r = await apiFetch('/api/tills'); if (r.ok) setTills(await r.json()); }, []);
  useEffect(() => {
    void fetchStores();
    void loadTills();
    void apiFetch('/api/device-profiles').then(async (r) => { if (r.ok) setProfiles(await r.json()); });
  }, [fetchStores, loadTills]);
  useEffect(() => { if (storeId) void fetchDeviceConfig(storeId); }, [storeId, fetchDeviceConfig]);

  const config = draft?.storeId === storeId ? draft.config : deviceConfigStoreId === storeId ? deviceConfig : null;
  const change = (kind: DeviceKind, patch: object) => { if (config) setDraft({ storeId, config: { ...config, [kind]: { ...config[kind], ...patch } } }); };

  const save = async () => {
    if (!config) return;
    setSaving(true);
    const r: any = await updateDeviceConfig(storeId, config);
    setSaving(false);
    if (r?.error) addToast('error', r.error); else setDraft(null);
  };

  const getCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await apiFetch('/api/tills/pair-code', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ store_id: storeId, name: adding!.name }) });
    const j = await r.json();
    setAdding({ name: adding!.name, code: r.ok ? j.code : undefined, error: r.ok ? undefined : j.error });
  };

  const disconnect = async (t: Till) => {
    if (!window.confirm(`Disconnect ${t.name}? It will stop working until it is set up again.${t.pending_count ? `\n\nIt last reported ${t.pending_count} sales not yet sent. Those will not arrive.` : ''}`)) return;
    const r = await apiFetch(`/api/tills/${t.device_id}/revoke`, { method: 'POST' });
    if (!r.ok) addToast('error', 'Could not disconnect the till');
    void loadTills();
  };

  const here = tills.filter((t) => t.store_id === storeId && !t.revoked_at);
  return (
    <div className="page-content">
      <div className="page-header">
        <div><h1>Tills and Devices</h1><p style={{ color: 'var(--text-muted)' }}>Set up the tills in each store and choose what is plugged into them.</p></div>
      </div>
      <div className="form-group" style={{ maxWidth: '360px' }}>
        <label className="form-label" htmlFor="device-store">Store</label>
        <select id="device-store" className="form-input" value={storeId} onChange={(e) => setChosen(e.target.value)}>
          {stores.map((s) => <option key={s.store_id} value={s.store_id}>{s.name}</option>)}
        </select>
      </div>

      <section className="card" style={{ padding: '24px', marginBottom: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
          <h2 style={{ fontSize: '1.1rem' }}>Installed tills</h2>
          <button className="btn btn-primary" disabled={!storeId} onClick={() => setAdding({ name: `Till ${here.length + 1}` })}>Add Till</button>
        </div>
        {here.length === 0 ? <p style={{ color: 'var(--text-muted)' }}>No installed tills in this store yet. Install the till app on the shop's PC, then press Add Till for its code.</p> : (
          <div style={{ overflowX: 'auto' }}><table className="data-table">
            <thead><tr><th>Till</th><th>Last seen</th><th>Last sent sales</th><th>Waiting</th><th>Version</th><th /></tr></thead>
            <tbody>{here.map((t) => (
              <tr key={t.device_id}><td>{t.name}</td><td>{when(t.last_seen_at)}</td><td>{when(t.last_sync_at)}</td><td>{t.pending_count}</td><td>{t.app_version || '—'}</td>
                <td><button className="btn btn-sm btn-danger" onClick={() => disconnect(t)}>Disconnect</button></td></tr>
            ))}</tbody></table></div>
        )}
      </section>

      <section className="card" style={{ padding: '24px' }}>
        <h2 style={{ fontSize: '1.1rem', marginBottom: '16px' }}>Devices in this store</h2>
        {!config ? <div className="spinner" /> : KINDS.map(({ kind, label, help }) => (
          <div key={kind} style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 1fr) minmax(220px, 2fr)', gap: '12px', alignItems: 'start', padding: '14px 0', borderTop: '1px solid var(--border-light)' }}>
            <label style={{ display: 'flex', gap: '10px', alignItems: 'center', fontWeight: 600 }}>
              <input type="checkbox" checked={config[kind].enabled} onChange={(e) => change(kind, { enabled: e.target.checked })} />{label}
            </label>
            <div>
              <select aria-label={`${label} model`} className="form-input" value={config[kind].profile_id} disabled={!config[kind].enabled} onChange={(e) => change(kind, { profile_id: e.target.value })}>
                {profiles.filter((p) => p.kind === kind).map((p) => <option key={p.profile_id} value={p.profile_id}>{p.name}</option>)}
              </select>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '6px' }}>{help}</p>
            </div>
          </div>
        ))}
        <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', padding: '14px 0', borderTop: '1px solid var(--border-light)' }}>
          Card machine: take the payment on the machine, then confirm it on the till. The two are not linked. Is your model missing from a list? Ask Performa BI to add it.
        </p>
        <button className="btn btn-primary" onClick={save} disabled={saving || !draft || draft.storeId !== storeId}>{saving ? 'Saving…' : 'Save Devices'}</button>
      </section>

      {adding && (
        <Modal isOpen onClose={() => { setAdding(null); void loadTills(); }} title="Add Till">
          {adding.code ? (
            <div style={{ textAlign: 'center' }}>
              <p>Type this code on the new till. It works once and lasts 15 minutes.</p>
              <div style={{ fontSize: '2.2rem', fontFamily: 'monospace', fontWeight: 700, letterSpacing: '3px', margin: '20px 0' }}>{adding.code}</div>
              <button className="btn btn-primary" onClick={() => { setAdding(null); void loadTills(); }}>Done</button>
            </div>
          ) : (
            <form onSubmit={getCode}>
              <label className="form-label" htmlFor="till-name">Name for this till</label>
              <input id="till-name" style={{ width: '100%' }} className="form-input" autoFocus maxLength={60} value={adding.name} onChange={(e) => setAdding({ name: e.target.value })} />
              {adding.error && <p role="alert" style={{ color: 'var(--error)', marginTop: '8px' }}>{adding.error}</p>}
              <button className="btn btn-primary" style={{ marginTop: '16px' }} disabled={!adding.name.trim()}>Get Code</button>
            </form>
          )}
        </Modal>
      )}
    </div>
  );
}
