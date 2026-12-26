import { Navigate, useNavigate } from 'react-router-dom';
import AuthCard from '../components/Auth/AuthCard';
import { homeFor, useAuthStore } from '../store/authStore';

/** For people who work for more than one company. */
export default function TenantSelect() {
  const navigate = useNavigate();
  const { companies, openCompany, signOut } = useAuthStore();
  if (companies.length < 2) return <Navigate to="/" replace />;
  return (
    <AuthCard icon="🏢" title="Choose a Company" text="Your login opens more than one.">
      <div style={{ display: 'grid', gap: '10px' }}>
        {companies.map((c) => <button key={c.schema_name} className="btn btn-primary" style={{ padding: '14px' }} onClick={() => { openCompany(c.schema_name); navigate(homeFor(useAuthStore.getState()) || '/', { replace: true }); }}>{c.name}</button>)}
        <button className="btn btn-ghost" onClick={() => void signOut()}>Sign Out</button>
      </div>
    </AuthCard>
  );
}
