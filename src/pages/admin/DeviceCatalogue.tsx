import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { useAuthStore } from '../../store/authStore';
import TillRelease from './TillRelease';
import Modal from '../../components/UI/Modal';
import { ScaleParser } from '../../devices/scaleProtocol';
import type { DeviceKind, DeviceProfile, ScaleProfile } from '../../devices/interfaces';

const STARTERS: Record<DeviceKind, Record<string, unknown>> = {
  scale: { protocol: 'ascii', baud: 9600, dataBits: 8, parity: 'none', stopBits: 1, poll: 'none' },
  printer: { language: 'escpos', columns: 48, baud: 9600 },
  drawer: { pin: 0 },
  scanner: {},
};
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

/** Super admins add the models Performa BI sells. Every shop can then pick them. */
export default function DeviceCatalogue() {
  const canEdit = useAuthStore((s) => s.userType) === 'super_admin';
  const [items, setItems] = useState<DeviceProfile[]>([]);
  const [edit, setEdit] = useState<(DeviceProfile & { isNew: boolean; text: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sample, setSample] = useState('');

  const load = useCallback(async () => { const r = await apiFetch('/api/admin/device-profiles'); if (r.ok) setItems(await r.json()); }, []);
  useEffect(() => { void load(); }, [load]);

  const open = (p?: DeviceProfile) => {
    setError(null); setSample('');
    const base = p ?? { profile_id: '', kind: 'scale' as DeviceKind, name: '', config: STARTERS.scale, is_active: true };
    setEdit({ ...base, isNew: !p, text: JSON.stringify(base.config, null, 2) });
  };
  let config: Record<string, unknown> | null = null;
  try { config = edit ? JSON.parse(edit.text) : null; } catch { /* shown below */ }

  let reading = '';
  if (edit?.kind === 'scale' && config && sample) {
    try {
      const raw = sample.replace(/<([0-9a-f]{2})>/gi, (_, h) => String.fromCharCode(parseInt(h, 16))) + '\r\n';
      const e = new ScaleParser(config as unknown as ScaleProfile).push(Uint8Array.from(raw, (c) => c.charCodeAt(0)))[0];
      reading = !e ? 'No weight found with these settings' : 'weight' in e ? `Reads as ${e.weight.kg.toFixed(3)} kg` : e.error;
    } catch { reading = 'The weight pattern is not valid'; }
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!edit || !config) return;
    const r = await apiFetch('/api/admin/device-profiles', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile_id: edit.isNew ? slug(edit.name) : edit.profile_id, kind: edit.kind, name: edit.name, config, is_active: edit.is_active }),
    });
    if (!r.ok) return setError((await r.json()).error || 'Could not save');
    setEdit(null); void load();
  };

  return (
    <div>
      <div className="page-header"><div><h1>Device Catalogue</h1><p>Scales, printers and drawers that shops can choose. A change here reaches every till the next time it is online.</p></div>
        {canEdit && <button className="btn btn-primary" onClick={() => open()}>Add Device</button>}</div>
      <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
        <table className="data-table"><thead><tr><th>Device</th><th>Type</th><th>Status</th><th /></tr></thead>
          <tbody>{items.map((p) => (
            <tr key={p.profile_id}><td>{p.name}</td><td style={{ textTransform: 'capitalize' }}>{p.kind}</td><td>{p.is_active ? 'Available' : 'Hidden'}</td>
              <td>{canEdit && <button className="btn btn-sm btn-ghost" onClick={() => open(p)}>Edit</button>}</td></tr>
          ))}</tbody></table>
      </div>
      <TillRelease />
      {edit && (
        <Modal isOpen onClose={() => setEdit(null)} title={edit.isNew ? 'Add Device' : 'Edit Device'}>
          <form onSubmit={save} style={{ display: 'grid', gap: '14px' }}>
            <div className="form-group" style={{ margin: 0 }}><label className="form-label" htmlFor="dev-name">Name shops will see</label>
              <input id="dev-name" className="form-input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required /></div>
            <div className="form-group" style={{ margin: 0 }}><label className="form-label" htmlFor="dev-kind">Type</label>
              <select id="dev-kind" className="form-input" value={edit.kind} disabled={!edit.isNew} onChange={(e) => { const kind = e.target.value as DeviceKind; setEdit({ ...edit, kind, text: JSON.stringify(STARTERS[kind], null, 2) }); }}>
                <option value="scale">Scale</option><option value="printer">Printer</option><option value="drawer">Cash drawer</option><option value="scanner">Scanner</option></select></div>
            <div className="form-group" style={{ margin: 0 }}><label className="form-label" htmlFor="dev-config">Settings</label>
              <textarea id="dev-config" className="form-input" rows={9} spellCheck={false} style={{ fontFamily: 'monospace' }} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
              {!config && <p role="alert" style={{ color: 'var(--error)' }}>This is not valid JSON</p>}
              {edit.kind === 'scale' && <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '6px' }}>
                protocol: digi, ascii (weight with kg or g), bare (number only) or custom (add "regex" with the weight in the first brackets, and "unit"). poll: none, auto, or bytes to send such as "57 0D".</p>}</div>
            {edit.kind === 'scale' && <div className="form-group" style={{ margin: 0 }}><label className="form-label" htmlFor="dev-sample">Try a line from the scale's manual</label>
              <input id="dev-sample" className="form-input" style={{ fontFamily: 'monospace' }} placeholder="ST,GS,+ 0.500kg   (write control codes as <0D>)" value={sample} onChange={(e) => setSample(e.target.value)} />
              {reading && <p role="status" style={{ marginTop: '6px' }}>{reading}</p>}</div>}
            <label style={{ display: 'flex', gap: '8px' }}><input type="checkbox" checked={edit.is_active} onChange={(e) => setEdit({ ...edit, is_active: e.target.checked })} />Shops can choose this device</label>
            {error && <p role="alert" style={{ color: 'var(--error)' }}>{error}</p>}
            <button className="btn btn-primary" disabled={!config || slug(edit.name).length < 3}>Save Device</button>
          </form>
        </Modal>
      )}
    </div>
  );
}
