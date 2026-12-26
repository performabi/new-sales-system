import { Navigate, useNavigate } from 'react-router-dom';
import AuthCard from '../components/Auth/AuthCard';
import { useAuthStore } from '../store/authStore';

/** A manager's first screen: run the business, or serve customers. */
export default function Start() {
  const navigate = useNavigate();
  const { superUser, profile, companies, activeTenantSchema, signOut } = useAuthStore();
  const company = companies.find((c) => c.schema_name === activeTenantSchema);
  if (superUser) return <Navigate to="/admin/dashboard" replace />;
  if (!company) return <Navigate to={companies.length > 1 ? '/tenant-select' : '/'} replace />;
  if (profile?.role === 'user') return <Navigate to="/open-till" replace />;
  return (
    <AuthCard icon="👋" title={company.name} text={`Hello ${profile?.full_name || ''}. Where would you like to go?`}>
      <div style={{ display: 'grid', gap: '10px' }}>
        <button className="btn btn-primary" style={{ padding: '14px' }} onClick={() => navigate(`/app/${company.slug}/dashboard`)}>Head Office</button>
        <button className="btn btn-primary" style={{ padding: '14px' }} onClick={() => navigate('/open-till')}>Till</button>
        {companies.length > 1 && <button className="btn btn-ghost" onClick={() => navigate('/tenant-select')}>Another Company</button>}
        <button className="btn btn-ghost" onClick={() => void signOut()}>Sign Out</button>
      </div>
    </AuthCard>
  );
}
