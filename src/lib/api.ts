import { useAuthStore } from '../store/authStore';
import { clearPosSession } from './posUrl';

function authHeaders(options?: RequestInit): Headers {
  const headers = new Headers(options?.headers);
  const state = useAuthStore.getState();
  const token = state.session?.access_token;
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const posToken = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('pos_token') : null;
  if (posToken) headers.set('X-POS-Token', posToken);
  return headers;
}

// Endpoints that legitimately return 401 (wrong PIN, invalid input, etc.)
// must NOT trigger the global session-expiry sign-out.
function isPublicApiPath(path: string, method?: string) {
  if (path.startsWith('/api/pos/login')) return true;
  if (path.startsWith('/api/app/tenant-info')) return true;
  if (path.startsWith('/api/loyalty-cards/create')) return true;
  if (path.startsWith('/api/stores') && (!method || method.toUpperCase() === 'GET')) return true;
  return false;
}

export async function apiFetch(path: string, options?: RequestInit) {
  const auth = useAuthStore.getState();
  // At a till the PIN's company counts. In head office it is the company that is open.
  const schema = auth.activeTenantSchema || (!auth.session && sessionStorage.getItem('pos_tenant_schema'));
  const separator = path.includes('?') ? '&' : '?';
  const url = schema ? `${path}${separator}tenant_schema=${encodeURIComponent(schema)}` : path;
  const headers = authHeaders(options);
  const hadBearer = !!headers.get('Authorization');
  const res = await fetch(url, { ...options, headers });
  // A till whose sign-in has run out. A wrong PIN is also a 401, so look at what it says.
  if (res.status === 401 && !hadBearer && headers.get('X-POS-Token')) {
    const said = (await res.clone().json().catch(() => null))?.error || '';
    if (/invalid session|enter your pin again/i.test(said)) { clearPosSession(); window.location.assign('/'); }
  }
  // Stale/expired browser session: sign out cleanly instead of showing
  // "Unauthorized" errors on every page.
  if (res.status === 401 && hadBearer && !isPublicApiPath(path, options?.method)) {
    void useAuthStore.getState().signOut().then(() => window.location.assign('/'));
  }
  return res;
}
