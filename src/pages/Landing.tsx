import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import AuthCard from '../components/Auth/AuthCard';
import { getPosStoreId } from '../lib/posUrl';
import { homeFor, useAuthStore } from '../store/authStore';

/** Head office sign-in, and asking for a new password. */
export default function Landing() {
  const auth = useAuthStore();
  const [forgot, setForgot] = useState(false); const [sentTo, setSentTo] = useState<string | null>(null);
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);

  if (auth.loading) return <AuthCard icon="🏢" title="Performa Sales System" />;
  if (auth.isRecoveryMode) return <Navigate to="/reset-password" replace />;
  const home = auth.session ? homeFor(auth) : null;
  if (home) return <Navigate to={home} replace />;

  const run = async (e: React.FormEvent, work: () => Promise<{ error: string | null }>, after?: () => void) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    const r = await work();
    setBusy(false);
    if (r.error) setError(r.error); else after?.();
  };
  const swap = (to: boolean) => { setForgot(to); setSentTo(null); setError(null); setPassword(''); auth.clearProblems(); };
  const notice = error || auth.linkProblem || auth.noAccess;
  const problem = notice && <div className="form-error" role="alert" style={{ marginBottom: '16px' }}>{notice}</div>;
  const emailField = (
    <div className="form-group"><label className="form-label" htmlFor="email">Email</label>
      <input id="email" type="email" className="form-input" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} required disabled={busy} /></div>
  );

  if (sentTo) return (
    <AuthCard icon="📧" title="Check Your Email" text={`If ${sentTo} belongs to an active account, a link to choose a new password is on its way.`}>
      <p style={{ fontSize: '0.9rem', color: 'var(--text-muted)', marginBottom: '20px' }}>Nothing after a few minutes? Check the spam folder and the spelling. If it still has not come, ask your manager whether your account is active.</p>
      <button className="btn btn-primary" style={{ width: '100%', padding: '12px' }} onClick={() => swap(false)}>Back to Sign In</button>
    </AuthCard>
  );
  if (forgot) return (
    <AuthCard icon="🔑" title="Forgotten Password" text="Enter the email you sign in with.">
      <form onSubmit={(e) => run(e, () => auth.requestReset(email.trim()), () => setSentTo(email.trim()))}>
        {emailField}{problem}
        <button className="btn btn-primary" style={{ width: '100%', padding: '12px' }} disabled={busy}>{busy ? 'Sending…' : 'Send Link'}</button>
        <button type="button" className="btn btn-ghost" style={{ width: '100%', marginTop: '8px' }} onClick={() => swap(false)}>Back</button>
      </form>
    </AuthCard>
  );
  return (
    <AuthCard icon="🏢" title="Performa Sales System" text="Sign in to head office or your till">
      <form onSubmit={(e) => run(e, () => auth.signIn(email.trim(), password))}>
        {emailField}
        <div className="form-group" style={{ marginBottom: '8px' }}><label className="form-label" htmlFor="password">Password</label>
          <input id="password" type="password" className="form-input" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required disabled={busy} /></div>
        <button type="button" className="btn btn-ghost" style={{ fontSize: '0.85rem', padding: '4px 8px', marginBottom: '16px' }} onClick={() => swap(true)}>Forgot password?</button>
        {problem}
        <button type="submit" className="btn btn-primary" style={{ width: '100%', padding: '12px' }} disabled={busy}>{busy ? 'Signing in…' : 'Sign In'}</button>
      </form>
      {getPosStoreId() && <a href="/open-till" style={{ display: 'block', textAlign: 'center', marginTop: '20px', fontSize: '0.9rem', color: 'var(--primary)' }}>Back to the till</a>}
    </AuthCard>
  );
}
