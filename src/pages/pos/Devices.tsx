import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { deviceManager } from '../../devices/DeviceManager';
import { useDevices } from '../../devices/useDevices';
import { desktop, type LocalDevices } from '../../devices/desktop';
import type { DeviceConfig, LinkState } from '../../devices/interfaces';

const WORDS: Record<LinkState, string> = { off: 'Not connected', connecting: 'Connecting…', connected: 'Connected', error: 'Problem' };

function Status({ link, message }: { link: LinkState; message?: string }) {
  const colour = link === 'connected' && !message ? '#67ffa6' : link === 'error' || message ? '#ffc857' : 'var(--text-muted)';
  return <p role="status" style={{ color: colour, margin: '4px 0 16px' }}>{message || WORDS[link]}</p>;
}

/** What is plugged into THIS computer. Which models the shop uses is chosen at head office. */
export default function PosDevices() {
  const storeId = sessionStorage.getItem('pos_store_id') || '';
  const { scale, printer } = useDevices();
  const [config, setConfig] = useState<DeviceConfig | null>(null);
  const [local, setLocal] = useState<LocalDevices>({});
  const [found, setFound] = useState<{ ports: Array<{ path: string; label: string }>; printers: string[] }>({ ports: [], printers: [] });
  const [message, setMessage] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  const refresh = useCallback(async () => {
    const res = await apiFetch(`/api/settings/devices?store_id=${encodeURIComponent(storeId)}`);
    if (res.ok) { const c = await res.json(); setConfig(c); deviceManager.applyConfig(c); }
    if (desktop) { setLocal(await desktop.devices.local()); setFound(await desktop.devices.list()); }
  }, [storeId]);
  useEffect(() => { void refresh(); }, [refresh]);

  const save = async (v: LocalDevices) => { setLocal(v); await desktop?.devices.setLocal(v); };
  const say = (problem: string | null, ok: string) => setMessage(problem || ok);
  const test = async () => say(await deviceManager.print([
    { type: 'title', text: 'TEST' }, { type: 'center', text: 'If you can read this, it works.' }, { type: 'rule' }, { type: 'text', text: 'Pound sign and amount', value: '£12.34' },
  ]), 'Test receipt sent');

  if (!config) return <div className="spinner" style={{ margin: '60px auto' }} />;
  const p = local.printer;
  return (
    <div style={{ maxWidth: '720px' }}>
      <h2>Devices on this till</h2>
      <p style={{ color: 'var(--text-muted)', margin: '4px 0 24px' }}>Models are chosen in head office, under Setup, then Devices.</p>
      {message && <p role="status" className="card" style={{ padding: '12px 16px', marginBottom: '16px' }}>{message}</p>}

      <section className="card" style={{ padding: '20px', marginBottom: '16px' }}>
        <h3>Scale</h3>
        {!config.scale.enabled ? <p style={{ color: 'var(--text-muted)' }}>Switched off for this store.</p> : (<>
          <p style={{ color: 'var(--text-muted)' }}>{config.scale.name}</p>
          <Status link={scale.link} message={scale.message} />
          <div style={{ fontSize: '2rem', fontFamily: 'monospace', fontWeight: 700, marginBottom: '16px' }}>{scale.weight ? `${scale.weight.kg.toFixed(3)} kg` : '— kg'}
            {scale.weight && <span style={{ fontSize: '0.9rem', marginLeft: '12px', fontWeight: 400 }}>{scale.weight.stable ? 'steady' : 'settling'}</span>}</div>
          {desktop ? (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <select aria-label="Scale port" className="form-input" style={{ flex: '1 1 240px' }} value={local.scalePort ?? ''} onChange={(e) => save({ ...local, scalePort: e.target.value })}>
                <option value="">Find it automatically</option>
                {found.ports.map((x) => <option key={x.path} value={x.path}>{x.label}</option>)}
              </select>
              <button className="btn btn-primary" disabled={searching} onClick={async () => {
                setSearching(true); setMessage('Put something on the scale. Looking on every port…');
                const r = await desktop!.devices.findScale();
                say(null, r.port ? `Found the scale on ${r.port}` : 'No scale answered. Check it is on, the cable is in, and its model is right in head office.');
                await refresh(); setSearching(false);
              }}>{searching ? 'Looking…' : 'Find My Scale'}</button>
            </div>
          ) : <button className="btn btn-primary" onClick={() => deviceManager.connectScale(true)}>Connect Scale</button>}
        </>)}
      </section>

      <section className="card" style={{ padding: '20px', marginBottom: '16px' }}>
        <h3>Receipt printer{config.drawer.enabled ? ' and cash drawer' : ''}</h3>
        {!config.printer.enabled ? <p style={{ color: 'var(--text-muted)' }}>Switched off for this store.</p> : (<>
          <p style={{ color: 'var(--text-muted)' }}>{config.printer.name}</p>
          <Status link={printer.link} message={printer.message} />
          {desktop ? (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '12px' }}>
              <select aria-label="How the printer is connected" className="form-input" style={{ width: '200px' }} value={p?.type ?? ''}
                onChange={(e) => save({ ...local, printer: e.target.value ? { type: e.target.value as 'windows', target: '' } : undefined })}>
                <option value="">Choose…</option>
                <option value="windows">USB (Windows printer)</option>
                <option value="serial">Serial cable (COM port)</option>
                <option value="network">Network (IP address)</option>
              </select>
              {p?.type === 'windows' && <select aria-label="Printer" className="form-input" style={{ flex: 1 }} value={p.target} onChange={(e) => save({ ...local, printer: { ...p, target: e.target.value } })}>
                <option value="">Choose the printer…</option>{found.printers.map((x) => <option key={x}>{x}</option>)}</select>}
              {p?.type === 'serial' && <select aria-label="Printer port" className="form-input" style={{ flex: 1 }} value={p.target} onChange={(e) => save({ ...local, printer: { ...p, target: e.target.value } })}>
                <option value="">Choose the port…</option>{found.ports.map((x) => <option key={x.path} value={x.path}>{x.label}</option>)}</select>}
              {p?.type === 'network' && <input aria-label="Printer address" className="form-input" style={{ flex: 1 }} placeholder="192.168.1.50" defaultValue={p.target} onBlur={(e) => save({ ...local, printer: { ...p, target: e.target.value.trim() } })} />}
            </div>
          ) : <button className="btn btn-primary" style={{ marginRight: '8px' }} onClick={() => deviceManager.connectPrinter(true)}>Connect Printer</button>}
          <button className="btn btn-ghost" disabled={!deviceManager.canPrint} onClick={test}>Print Test</button>
          {config.drawer.enabled && <button className="btn btn-ghost" disabled={!deviceManager.canPrint} style={{ marginLeft: '8px' }} onClick={async () => say(await deviceManager.openDrawer(), 'Drawer signal sent')}>Open Drawer</button>}
        </>)}
      </section>

      <section className="card" style={{ padding: '20px' }}>
        <h3>Barcode scanner</h3>
        <p style={{ color: 'var(--text-muted)', marginBottom: '8px' }}>{config.scanner.name}. No setup needed. Scan here to check it:</p>
        <input aria-label="Scanner test" className="form-input" placeholder="Scan any barcode" />
      </section>
    </div>
  );
}
