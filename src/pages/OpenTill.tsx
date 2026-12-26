import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import AuthCard from '../components/Auth/AuthCard';
import ForceChangePassword from '../components/Auth/ForceChangePassword';
import { apiFetch } from '../lib/api';
import { buildPosUrl, getPosStoreId, getPosStoreRef, getPosTenantSlug } from '../lib/posUrl';
import { useAuthStore } from '../store/authStore';

interface Store { store_id: string; name: string; address?: string; store_number?: string | null }

/** Turns this browser into the till for one store. Staff go straight in; managers choose. */
export default function OpenTill() {
  const navigate = useNavigate();
  const { session, superUser, support, profile, loading, companies, activeTenantSchema, signOut } = useAuthStore();
  const [stores, setStores] = useState<Store[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const started = useRef(false);
  const alreadyOpen = !!getPosStoreId() && !!getPosTenantSlug() && !session;
  const staff = profile?.role === 'user';

  const open = useCallback(async (storeId?: string | null) => {
    setBusy(true); setError('');
    try {
      const res = await apiFetch('/api/pos/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ store_id: storeId || undefined }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'The till could not be opened');
      // The till screen must not be able to reach head office, so that sign-in ends here
      await useAuthStore.getState().signOut();
      const values: Record<string, string> = {
        pos_token: data.pos_token, pos_store_id: data.store.store_id, pos_store_name: data.store.name,
        pos_store_number: data.store.store_number || data.store.store_id.slice(0, 8),
        pos_tenant_schema: data.tenant.schema, pos_tenant_slug: data.tenant.slug,
        pos_user_id: data.user.user_id, pos_user_name: data.user.full_name || '', pos_user_role: 'user',
      };
      for (const [k, v] of Object.entries(values)) sessionStorage.setItem(k, v);
      window.location.assign(buildPosUrl(data.tenant.slug, data.store.name, '/dashboard'));
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }, []);

  useEffect(() => {
    if (loading || !session || !activeTenantSchema || superUser || started.current) return;
    started.current = true;
    if (staff) { void open(profile?.assigned_store_id); return; }
    void apiFetch('/api/stores').then(async (r) => {
      if (!r.ok) return setError('The stores could not be loaded');
      const list = (await r.json()) as Store[];
      setStores(list);
    });
  }, [loading, session, activeTenantSchema, superUser, staff, profile, open]);

  if (loading) return <AuthCard icon="🏪" title="Till" />;
  if (alreadyOpen) return <Navigate to={buildPosUrl(getPosTenantSlug(), getPosStoreRef(), '/dashboard')} replace />;
  if (!session) return busy ? <AuthCard icon="🏪" title="Opening the Till" /> : <Navigate to="/" replace />;
  if (superUser) return (
    <AuthCard icon="🏪" title="Till" text={support ? 'Tills cannot be opened through support access.' : 'The platform team does not use tills.'}>
      <button className="btn btn-primary" style={{ width: '100%' }} onClick={() => navigate('/admin/dashboard')}>Back</button>
    </AuthCard>
  );
  if (profile?.requires_password_change) return <ForceChangePassword />;
  if (!activeTenantSchema) return <Navigate to={companies.length > 1 ? '/tenant-select' : '/'} replace />;
  return (
    <AuthCard icon="🏪" title={staff ? 'Opening the Till' : 'Which Store?'} text={staff ? undefined : 'This signs you out of head office on this computer.'}>
      {error && <div className="form-error" role="alert" style={{ marginBottom: '16px' }}>{error}</div>}
      <div style={{ display: 'grid', gap: '10px' }}>
        {stores?.map((s) => <button key={s.store_id} className="btn btn-primary" style={{ padding: '14px' }} disabled={busy} onClick={() => void open(s.store_id)}>{s.name}</button>)}
        {stores?.length === 0 && <p>No stores yet. Add one in head office under Stores.</p>}
        {!staff && <button className="btn btn-ghost" onClick={() => navigate('/start')}>Back</button>}
        {staff && error && <button className="btn btn-primary" onClick={() => void open(profile?.assigned_store_id)}>Try Again</button>}
        <button className="btn btn-ghost" onClick={() => void signOut()}>Sign Out</button>
      </div>
    </AuthCard>
  );
}
