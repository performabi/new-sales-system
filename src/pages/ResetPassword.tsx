import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import AuthCard from '../components/Auth/AuthCard';
import NewPassword from '../components/Auth/NewPassword';
import { useAuthStore } from '../store/authStore';

/** Only opens from the link in an invite or reset email. */
export default function ResetPassword() {
  const navigate = useNavigate();
  const { finishReset, isRecoveryMode, session, loading } = useAuthStore();
  const [done, setDone] = useState(false);
  const back = <button className="btn btn-primary" style={{ width: '100%', padding: '12px' }} onClick={() => navigate('/', { replace: true })}>Go to Sign In</button>;
  if (loading) return <AuthCard icon="🔑" title="One Moment…" />;
  if (done) return <AuthCard icon="✅" title="Password Saved" text="Sign in with your new password. Any other device that was signed in has been signed out.">{back}</AuthCard>;
  if (!isRecoveryMode || !session) return <AuthCard icon="🔑" title="This Link Does Not Work" text='It has expired or was already used. On the sign-in page, press "Forgot password?" to get a new one.'>{back}</AuthCard>;
  return (
    <AuthCard icon="🔑" title="Choose Your Password" text={session.user.email}>
      <NewPassword button="Save Password" onSave={async (p) => { const r = await finishReset(p); if (!r.error) setDone(true); return r; }} />
    </AuthCard>
  );
}
