import { useState, useEffect } from 'react';
import { useAuthStore } from '../../store/authStore';
import { passwordProblem } from '../../lib/password';
import { apiFetch } from '../../lib/api';

export default function AdminSettings() {
  const { superUser, userType } = useAuthStore();
  const [fullName, setFullName] = useState(superUser?.full_name || '');
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [changingPw, setChangingPw] = useState(false);
  const [pwMsg, setPwMsg] = useState<string | null>(null);

  const [pin, setPin] = useState('');
  const [changingPin, setChangingPin] = useState(false);
  const [pinMsg, setPinMsg] = useState<string | null>(null);
  const [pinIsSet, setPinIsSet] = useState(false);

  useEffect(() => {
    if (!superUser) return;
    (async () => {
      const res = await apiFetch('/api/admin/settings/me');
      if (res.ok) setPinIsSet((await res.json()).pin_is_set);
    })();
  }, [superUser]);

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveMsg(null);
    if (!fullName.trim()) return;
    setSaving(true);
    const res = await apiFetch('/api/admin/settings/me', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ full_name: fullName.trim() }),
    });
    setSaving(false);
    if (!res.ok) {
      setSaveMsg('Error: ' + ((await res.json().catch(() => null))?.error || 'request failed'));
    } else {
      setSaveMsg('Name updated');
      useAuthStore.getState().setSuperUser(
        superUser ? { ...superUser, full_name: fullName.trim() } : null,
      );
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwMsg(null);
    const bad = passwordProblem(newPw);
    if (bad) { setPwMsg(`Error: ${bad}`); return; }
    if (newPw !== confirmPw) { setPwMsg('Error: the two passwords are not the same'); return; }
    setChangingPw(true);
    try {
      const res = await apiFetch('/api/me/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_password: currentPw, new_password: newPw }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPwMsg('Error: ' + (data.error || 'request failed'));
      } else {
        setPwMsg('Password changed');
        setNewPw('');
        setCurrentPw('');
        setConfirmPw('');
      }
    } catch {
      setPwMsg('Error: network error');
    } finally {
      setChangingPw(false);
    }
  };

  const generatePin = () => {
    const digits = Array.from(crypto.getRandomValues(new Uint32Array(8)), (n) => n % 10).join('');
    setPin(digits);
  };

  const handleChangePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinMsg(null);
    if (!/^\d{6,8}$/.test(pin)) { setPinMsg('PIN must be 6-8 digits'); return; }
    setChangingPin(true);
    try {
      const res = await apiFetch('/api/admin/settings/change-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: superUser?.super_user_id, pin }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPinMsg('Error: ' + (data.error || 'request failed'));
      } else {
        setPinMsg('PIN set');
        setPinIsSet(true);
        setPin('');
      }
    } catch {
      setPinMsg('Error: network error');
    } finally {
      setChangingPin(false);
    }
  };

  return (
    <div style={{ maxWidth: '640px' }}>
      <h1 style={{ fontSize: '1.75rem', marginBottom: '4px' }}>Settings</h1>
      <p style={{ color: 'var(--text-muted)', marginBottom: '32px' }}>
        Your system account settings
      </p>

      {/* Profile card */}
      <div className="card" style={{ marginBottom: '24px' }}>
        <h3 style={{ marginBottom: '16px' }}>Profile</h3>
        <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr', gap: '8px 16px', fontSize: '0.9rem', marginBottom: '20px' }}>
          <span style={{ color: 'var(--text-muted)' }}>Email</span>
          <span>{superUser?.email}</span>
          <span style={{ color: 'var(--text-muted)' }}>Role</span>
          <span>
            <span className={`badge ${userType === 'super_admin' ? 'badge-success' : 'badge-warning'}`}>
              {userType === 'super_admin' ? 'Super Admin' : 'Support'}
            </span>
          </span>
        </div>
        <form onSubmit={handleSaveName}>
          <div className="form-group">
            <label className="form-label">Full Name</label>
            <div style={{ display: 'flex', gap: '8px' }}>
              <input
                className="form-input"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
                style={{ flex: 1 }}
              />
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </div>
          {saveMsg && (
            <p style={{
              marginTop: '8px',
              fontSize: '0.85rem',
              color: saveMsg.startsWith('Error') ? '#ef4444' : '#088f8f',
            }}>
              {saveMsg.startsWith('Error') ? '❌ ' : '✅ '}{saveMsg}
            </p>
          )}
        </form>
      </div>

      {/* Password card */}
      <div className="card">
        <h3 style={{ marginBottom: '16px' }}>Change Password</h3>
        <form onSubmit={handleChangePassword}>
          <div className="form-group">
            <label className="form-label" htmlFor="current-pw">Current Password</label>
            <input id="current-pw" className="form-input" type="password" autoComplete="current-password" value={currentPw} onChange={(e) => setCurrentPw(e.target.value)} required />
          </div>
          <div className="form-group">
            <label className="form-label">New Password</label>
            <input
              className="form-input"
              type="password"
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
              required
              minLength={8} autoComplete="new-password"
            />
          </div>
          <div className="form-group">
            <label className="form-label">Confirm Password</label>
            <input
              className="form-input"
              type="password"
              value={confirmPw}
              onChange={(e) => setConfirmPw(e.target.value)}
              required
              minLength={8} autoComplete="new-password"
            />
          </div>
          {pwMsg && (
            <p style={{
              marginTop: '8px',
              marginBottom: '12px',
              fontSize: '0.85rem',
              color: pwMsg.startsWith('Error') ? '#ef4444' : '#088f8f',
            }}>
              {pwMsg.startsWith('Error') ? '❌ ' : '✅ '}{pwMsg}
            </p>
          )}
          <button type="submit" className="btn btn-primary" disabled={changingPw}>
            {changingPw ? 'Updating...' : 'Update Password'}
          </button>
        </form>
      </div>

      {/* Terminal PIN card */}
      <div className="card" style={{ marginTop: '24px' }}>
        <h3 style={{ marginBottom: '16px' }}>Terminal PIN</h3>
        <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', marginBottom: '16px' }}>
          Use this PIN to access the POS terminal. Must be 6-8 digits.
        </p>
        <p style={{ fontSize: '0.85rem', marginBottom: '12px' }}>
          Status: {pinIsSet ? <span style={{ color: '#088f8f' }}>Set</span> : <span style={{ color: '#ef4444' }}>Not set</span>}
        </p>
        <form onSubmit={handleChangePin}>
          <div className="form-group">
            <label className="form-label">PIN</label>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <input
                className="form-input"
                type="password"
                inputMode="numeric"
                pattern="[0-9]{6,8}"
                maxLength={8}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                placeholder="Enter 6-8 digit PIN"
                style={{ flex: 1, maxWidth: '200px' }}
              />
              <button type="button" className="btn" onClick={generatePin} style={{ fontSize: '0.85rem' }}>
                Generate
              </button>
            </div>
          </div>
          {pinMsg && (
            <p style={{
              marginTop: '8px',
              marginBottom: '12px',
              fontSize: '0.85rem',
              color: pinMsg.startsWith('Error') ? '#ef4444' : '#088f8f',
            }}>
              {pinMsg.startsWith('Error') ? '\u274C ' : '\u2705 '}{pinMsg}
            </p>
          )}
          <button type="submit" className="btn btn-primary" disabled={changingPin || pin.length < 6}>
            {changingPin ? 'Saving...' : 'Set PIN'}
          </button>
        </form>
      </div>
    </div>
  );
}
