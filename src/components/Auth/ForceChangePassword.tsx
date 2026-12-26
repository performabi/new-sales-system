import AuthCard from './AuthCard';
import NewPassword from './NewPassword';
import { useAuthStore } from '../../store/authStore';

/** Shown until a temporary password is replaced. */
export default function ForceChangePassword() {
  const { changePassword, signOut } = useAuthStore();
  return (
    <AuthCard icon="🔒" title="Choose Your Password" text="You signed in with a temporary password. Choose your own to continue.">
      <NewPassword button="Save Password" onSave={changePassword} />
      <button className="btn btn-ghost" style={{ width: '100%', marginTop: '8px' }} onClick={() => void signOut()}>Sign Out</button>
    </AuthCard>
  );
}
