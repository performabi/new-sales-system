import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiFetch } from '../../lib/api';
import { useAuthStore } from '../../store/authStore';

const bar = { padding: '10px 20px', display: 'flex', gap: '16px', alignItems: 'center', flexWrap: 'wrap' as const, fontSize: '0.9rem', fontWeight: 600, marginBottom: '20px', borderRadius: '8px' };

/** Shown on every head office page while the Performa BI team is inside a company. */
export function SupportBanner() {
  const { support, setSupport } = useAuthStore();
  const navigate = useNavigate();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(t); }, []);
  const left = support ? Math.max(0, Math.ceil((Date.parse(support.expires_at) - now) / 60_000)) : 0;
  const leave = async () => { await apiFetch('/api/admin/support/end', { method: 'POST' }).catch(() => null); setSupport(null); navigate('/admin/tenants', { replace: true }); };
  if (!support) return null;
  return (
    <div role="status" style={{ ...bar, background: '#ffc857', color: '#1d1a00' }}>
      <span>Support access to {support.name}{support.read_only ? ', view only' : ''}. {left ? `${left} min left.` : 'Time is up.'}</span>
      <button className="btn btn-sm" style={{ background: '#1d1a00', color: '#fff', marginLeft: 'auto' }} onClick={leave}>Close Support Access</button>
    </div>
  );
}

/** Tells the company about its trial. It never stops the tills. */
export function TrialBanner() {
  const schema = useAuthStore((s) => s.activeTenantSchema);
  const [ends, setEnds] = useState<string | null>(null);
  const [today] = useState(() => Date.now());
  useEffect(() => { void apiFetch('/api/company/plan').then(async (r) => { if (r.ok) setEnds((await r.json()).trial_ends); }).catch(() => {}); }, [schema]);
  if (!ends) return null;
  const days = Math.ceil((Date.parse(ends) - today) / 86_400_000);
  if (days > 14) return null;
  return <div role="status" style={{ ...bar, background: 'rgba(255,200,87,0.18)', border: '1px solid rgba(255,200,87,0.5)' }}>{days > 0 ? `Your trial ends in ${days} ${days === 1 ? 'day' : 'days'}.` : 'Your trial has ended.'} <a href="mailto:info@performabi.com" style={{ color: 'var(--primary)' }}>Contact Performa BI</a></div>;
}
