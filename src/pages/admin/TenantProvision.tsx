import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiFetch } from '../../lib/api';
import type { TenantPlan } from '../../types';

export default function AdminTenantProvision() {
  const navigate = useNavigate();
  const [plans, setPlans] = useState<TenantPlan[]>([]);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [planId, setPlanId] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminName, setAdminName] = useState('');
  const [legal, setLegal] = useState('');
  const [store, setStore] = useState({ name: '', address: '', postcode: '', vat_number: '' });
  const [warnings, setWarnings] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    apiFetch('/api/admin/plans')
      .then((r) => r.json())
      .then((data) => {
        const open = (data as TenantPlan[]).filter((p) => p.is_active);
        setPlans(open);
        if (open.length > 0) setPlanId(open[0].plan_id);
      })
      .catch(() => {});
  }, []);

  const generateSlug = (val: string) => {
    const s = val.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    setSlug(s);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setWarnings([]);

    if (!name || !slug || !planId || !adminEmail || !adminName) {
      setError('All fields are required');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch('/api/admin/provision-tenant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, slug, plan_id: planId, admin_email: adminEmail, admin_name: adminName, legal_name: legal, store }),
      });

      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Provisioning failed');
        return;
      }

      setSuccess(`${name} is ready.${data.warnings.length ? '' : ` An invite was sent to ${adminEmail}.`}`);
      setWarnings(data.warnings);
      setLegal('');
      setStore({ name: '', address: '', postcode: '', vat_number: '' });
      setName('');
      setSlug('');
      setAdminEmail('');
      setAdminName('');
    } catch {
      setError('Network error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div>
      <div style={{ marginBottom: '24px' }}>
        <button className="btn btn-ghost" onClick={() => navigate('/admin/tenants')} style={{ marginBottom: '12px' }}>
          ← Back to Tenants
        </button>
        <h1 style={{ fontSize: '1.75rem', margin: 0 }}>Provision New Company</h1>
        <p style={{ color: 'var(--text-muted)', marginTop: '4px' }}>
          Creates the company with its own private data area, its first store and starter categories, and invites the main user.
        </p>
      </div>

      {success && (
        <div className="card" style={{ padding: '20px', marginBottom: '24px', border: '1px solid #088f8f', background: 'rgba(8,143,143,0.1)' }}>
          <p style={{ color: '#088f8f', fontWeight: 600 }}>✅ {success}</p>
          {warnings.map((w) => <p key={w} style={{ marginTop: '8px' }}>{w}</p>)}
          <button className="btn btn-ghost btn-sm" style={{ marginTop: '12px' }} onClick={() => navigate('/admin/tenants')}>See All Companies</button>
        </div>
      )}

      <div className="card" style={{ maxWidth: '600px' }}>
        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label className="form-label">Company Name</label>
            <input className="form-input" value={name} onChange={(e) => { setName(e.target.value); generateSlug(e.target.value); }} required />
          </div>

          <div className="form-group">
            <label className="form-label">Web address name</label>
            <input className="form-input" value={slug} onChange={(e) => setSlug(e.target.value)} required style={{ fontFamily: 'monospace' }} />
          </div>

          <div className="form-group">
            <label className="form-label">Plan</label>
            <select className="form-input" value={planId} onChange={(e) => setPlanId(e.target.value)} required>
              <option value="">Select a plan…</option>
              {plans.map((p) => (
                <option key={p.plan_id} value={p.plan_id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="pv-legal">Legal company name (optional)</label>
            <input id="pv-legal" className="form-input" value={legal} onChange={(e) => setLegal(e.target.value)} placeholder="Shown in the loyalty terms" />
          </div>
          <h3 style={{ fontSize: '1rem', margin: '24px 0 12px' }}>First store (optional)</h3>
          {([['name', 'Store name'], ['address', 'Address'], ['postcode', 'Postcode'], ['vat_number', 'VAT number']] as const).map(([k, label]) => (
            <div className="form-group" key={k}><label className="form-label" htmlFor={`pv-${k}`}>{label}</label>
              <input id={`pv-${k}`} className="form-input" value={store[k]} required={!!store.name && k !== 'vat_number' && k !== 'name'} onChange={(e) => setStore({ ...store, [k]: e.target.value })} /></div>))}

          <hr style={{ border: 'none', borderTop: '1px solid var(--border-medium)', margin: '24px 0' }} />

          <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginBottom: '16px' }}>
            They get an email to set their password. If they already have a login, it will open this company too.
          </p>

          <div className="form-group">
            <label className="form-label">Admin Email</label>
            <input className="form-input" type="email" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} required />
          </div>

          <div className="form-group">
            <label className="form-label">Admin Full Name</label>
            <input className="form-input" value={adminName} onChange={(e) => setAdminName(e.target.value)} required />
          </div>

          {error && <div className="form-error" style={{ marginBottom: '16px' }}>{error}</div>}

          <button type="submit" className="btn btn-primary" style={{ width: '100%', padding: '12px' }} disabled={submitting}>
            {submitting ? 'Provisioning…' : 'Provision Tenant'}
          </button>
        </form>
      </div>
    </div>
  );
}
