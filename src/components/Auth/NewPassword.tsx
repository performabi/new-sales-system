import { useState } from 'react';
import { PASSWORD_MIN, passwordProblem } from '../../lib/password';

interface Props { button: string; onSave: (password: string) => Promise<{ error: string | null }> }

/** Choose a new password, twice. Used for resets, invites and temporary passwords. */
export default function NewPassword({ button, onSave }: Props) {
  const [password, setPassword] = useState(''); const [again, setAgain] = useState(''); const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const bad = passwordProblem(password) || (password !== again ? 'The two passwords are not the same' : null);
    if (bad) return setError(bad);
    setBusy(true); setError(null);
    const r = await onSave(password);
    setBusy(false);
    if (r.error) setError(r.error);
  };
  return (
    <form onSubmit={submit}>
      <div className="form-group"><label className="form-label" htmlFor="new-password">New password</label>
        <input id="new-password" type={show ? 'text' : 'password'} className="form-input" autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} required disabled={busy} aria-describedby="password-help" />
        <p id="password-help" style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '6px' }}>At least {PASSWORD_MIN} characters. Three unrelated words work well.</p></div>
      <div className="form-group"><label className="form-label" htmlFor="again-password">Type it again</label>
        <input id="again-password" type={show ? 'text' : 'password'} className="form-input" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required disabled={busy} /></div>
      <label style={{ display: 'flex', gap: '8px', margin: '0 0 16px', fontSize: '0.9rem' }}><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />Show password</label>
      {error && <div className="form-error" role="alert" style={{ marginBottom: '16px' }}>{error}</div>}
      <button type="submit" className="btn btn-primary" style={{ width: '100%', padding: '12px' }} disabled={busy}>{busy ? 'Saving…' : button}</button>
    </form>
  );
}
