import { useEffect, useState } from 'react';
import { desktop } from '../../devices/desktop';

/** First run of the installed till: link it to a store with a one-time code. */
export default function PairTill({ onPaired }: { onPaired: () => void }) {
  const [code, setCode] = useState('');
  const [server, setServer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { void desktop?.status().then((s) => setServer(s.server)); }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    const r = await desktop!.pair(server.trim(), code.trim());
    setBusy(false);
    if (r.ok) onPaired(); else setError(r.error || 'Could not set up this till');
  };
  return (
    <form onSubmit={submit} className="card" style={{ maxWidth: '440px', margin: '60px auto', padding: '32px' }}>
      <h1 style={{ fontSize: '1.6rem', marginBottom: '8px' }}>Set up this till</h1>
      <p style={{ color: 'var(--text-muted)', marginBottom: '24px' }}>In head office, open Setup, then Devices, and press Add Till. Type the code it shows here.</p>
      <label className="form-label" htmlFor="pair-code">Till code</label>
      <input id="pair-code" className="form-input" autoFocus autoComplete="off" placeholder="ABCDE-12345" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())}
        style={{ width: '100%', fontFamily: 'monospace', fontSize: '1.4rem', textAlign: 'center', letterSpacing: '2px' }} />
      <details style={{ margin: '16px 0' }}>
        <summary style={{ cursor: 'pointer', color: 'var(--text-muted)', fontSize: '0.85rem' }}>Head office address</summary>
        <input aria-label="Head office address" className="form-input" style={{ width: '100%', marginTop: '8px' }} value={server} onChange={(e) => setServer(e.target.value)} />
      </details>
      {error && <p role="alert" style={{ color: 'var(--error)', marginBottom: '12px' }}>{error}</p>}
      <button className="btn btn-primary" style={{ width: '100%' }} disabled={busy || code.replace(/[^A-Z0-9]/g, '').length !== 10 || !server}>{busy ? 'Setting up…' : 'Set Up Till'}</button>
    </form>
  );
}
