// The installed Windows till: staff type a PIN. The till already knows its company and
// store from when it was set up, so a PIN only has to say who is using it.
import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import PairTill from '../../components/Pos/PairTill';
import TillStatusBar from '../../components/Pos/TillStatusBar';
import { desktop } from '../../devices/desktop';
import { buildPosUrl } from '../../lib/posUrl';

export default function PosEntry() {
  const [pin, setPin] = useState('');
  const [paired, setPaired] = useState<boolean | null>(desktop ? null : true);
  const [pinError, setPinError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const navigate = useNavigate();

  useEffect(() => { void desktop?.status().then((s) => setPaired(s.paired)); }, []);

  const handleKeypadPress = (digit: string) => {
    if (pin.length >= 8) return;
    setPin((prev) => prev + digit);
    setPinError('');
  };

  const handleClear = () => {
    setPin('');
    setPinError('');
  };

  const handleBackspace = () => {
    setPin((prev) => prev.slice(0, -1));
    setPinError('');
  };

  const handlePinSubmit = async () => {
    if (pin.length < 4) return;
    setSubmitting(true);
    setPinError('');
    try {
      const res = await fetch('/api/pos/pin-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }) });
      const data = await res.json();
      if (!res.ok) { setPinError(data.error || 'Invalid PIN'); setPin(''); setSubmitting(false); return; }
      const values: Record<string, string> = {
        pos_token: data.pos_token, pos_user_id: data.user.user_id, pos_user_name: data.user.full_name || '', pos_user_role: data.user.role,
        pos_store_id: data.user.assigned_store_id, pos_store_name: data.user.assigned_store_name || '',
        pos_store_number: data.store_number || data.user.assigned_store_id.slice(0, 8), pos_tenant_schema: data.tenant_schema, pos_tenant_slug: data.tenant_slug,
      };
      for (const [k, v] of Object.entries(values)) sessionStorage.setItem(k, v);
      navigate(buildPosUrl(data.tenant_slug, data.user.assigned_store_name, '/dashboard'), { replace: true });
    } catch {
      setPinError('Something went wrong on this till');
      setSubmitting(false);
    }
  };

  if (paired === null) return null;
  if (!paired) return <PairTill onPaired={() => setPaired(true)} />;

  return (
    <><TillStatusBar />
    <div style={{ maxWidth: '720px', margin: '40px auto', padding: '0 16px' }}>
      <div style={{ textAlign: 'center', marginBottom: '32px' }}>
        <h1 style={{ fontSize: '2rem', marginBottom: '4px' }}>POS Access</h1>
        <p style={{ color: 'var(--text-muted)' }}>Enter your 4-8 digit Terminal PIN</p>
      </div>
      <div style={{ textAlign: 'center' }}>
        <div style={{ fontSize: '2rem', letterSpacing: '8px', margin: '16px 0', fontFamily: 'monospace', color: 'var(--text-primary)' }}>
          {pin ? '\u2022'.repeat(pin.length) : '\u2014'}
        </div>
        {pinError && <div style={{ color: 'var(--danger)', fontSize: '0.85rem', marginBottom: '12px' }}>{pinError}</div>}
        <div style={{
          display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px',
          maxWidth: '260px', margin: '0 auto',
        }}>
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
            <button
              key={n}
              className="btn btn-ghost"
              style={{ fontSize: '1.3rem', padding: '14px', fontWeight: 700 }}
              onClick={() => handleKeypadPress(String(n))}
            >
              {n}
            </button>
          ))}
          <button
            className="btn btn-ghost"
            style={{ fontSize: '0.8rem', padding: '14px' }}
            onClick={handleClear}
          >
            CLR
          </button>
          <button
            className="btn btn-ghost"
            style={{ fontSize: '1.3rem', padding: '14px', fontWeight: 700 }}
            onClick={() => handleKeypadPress('0')}
          >
            0
          </button>
          <button
            className="btn btn-ghost"
            style={{ fontSize: '0.8rem', padding: '14px' }}
            onClick={handleBackspace}
          >
            {'\u232b'}
          </button>
        </div>

        <button
          className="btn btn-primary"
          style={{ marginTop: '20px', width: '100%', maxWidth: '260px' }}
          onClick={handlePinSubmit}
          disabled={pin.length < 4 || submitting}
        >
          {submitting ? 'Verifying\u2026' : 'Confirm'}
        </button>
      </div>
    </div></>
  );
}
