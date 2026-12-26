// Who is signed in, and what they may open. The server decides that (GET /api/me)
// from the staff lists; this file only remembers the answer.
import { create } from 'zustand';
import type { Session, User } from '@supabase/supabase-js';
import type { SuperUser, UserProfile } from '../types';
import { getSupabaseClient } from '../lib/supabaseClient';

export type UserType = 'super_admin' | 'support' | 'tenant_admin' | 'tenant_user' | null;
export interface Company { schema_name: string; name: string; slug: string; profile: UserProfile }

/** The Performa BI team, inside one company's head office for a limited time */
export interface SupportAccess { schema_name: string; slug: string; name: string; expires_at: string; read_only: boolean }

const SUPPORT_KEY = 'support_access'; const COMPANY_KEY = 'company'; const RECOVERY_KEY = 'choose_password';
const POS_KEYS = ['pos_session', 'pos_token', 'pos_store_id', 'pos_store_name', 'pos_user_id', 'pos_user_name', 'pos_user_role', 'pos_store_number', 'pos_tenant_schema', 'pos_tenant_slug'];

interface AuthState {
  session: Session | null;
  user: User | null;
  profile: UserProfile | null;
  superUser: SuperUser | null;
  userType: UserType;
  loading: boolean;
  /** Arrived from an invite or reset email and must choose a password first */
  isRecoveryMode: boolean;
  /** The link in the email was used before or is too old */
  linkProblem: string | null;
  /** Signed in, but not registered anywhere (or no longer active) */
  noAccess: string | null;
  companies: Company[];
  activeTenantSchema: string | null;
  support: SupportAccess | null;
  setSupport: (s: SupportAccess | null) => void;
  setSuperUser: (superUser: SuperUser | null) => void;
  initialize: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  logout: () => Promise<void>;
  /** Replaces a temporary password while signed in */
  changePassword: (newPassword: string) => Promise<{ error: string | null }>;
  requestReset: (email: string) => Promise<{ error: string | null }>;
  /** Finishes a reset or an invite, then signs out everywhere */
  finishReset: (newPassword: string) => Promise<{ error: string | null }>;
  openCompany: (schema: string) => Company | null;
  clearProblems: () => void;
}

const EMPTY = { profile: null, superUser: null, userType: null as UserType, companies: [] as Company[], activeTenantSchema: null, support: null };

function savedSupport(): SupportAccess | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(SUPPORT_KEY) || 'null') as SupportAccess | null;
    return s && Date.parse(s.expires_at) > Date.now() ? s : null;
  } catch { return null; }
}

const typeOf = (role: string): UserType => (role === 'user' ? 'tenant_user' : 'tenant_admin');
const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

/** What the address says when someone arrives from an email. Read once, before Supabase clears it. */
function readEmailLink(): { recovery: boolean; problem: string | null } {
  const p = new URLSearchParams(`${window.location.search.slice(1)}&${window.location.hash.slice(1)}`);
  if (p.get('error') || p.get('error_code')) return { recovery: false, problem: 'That link has expired or was already used. Ask for a new one.' };
  return { recovery: ['recovery', 'invite', 'signup'].includes(p.get('type') || ''), problem: null };
}

let listening = false;
let loadingFor: { id: string; done: Promise<void> } | null = null;

export const useAuthStore = create<AuthState>((set, get) => {
  /** Asks the server what this person may open. One request, shared by everyone waiting for it. */
  const loadAccess = (session: Session): Promise<void> => {
    if (loadingFor?.id === session.user.id) return loadingFor.done;
    const work = (async () => {
      let res: Response | null = null;
      for (let i = 0; i < 3 && !res?.ok; i++) {
        if (i) await new Promise((r) => setTimeout(r, 600 * i));
        res = await fetch('/api/me', { headers: { Authorization: `Bearer ${session.access_token}` } }).catch(() => null);
        if (res?.status === 401) break;
      }
      if (!res?.ok) {
        if (res?.status === 401) await get().signOut();
        else set({ ...EMPTY, noAccess: 'Your account could not be loaded. Check the internet and reload the page.' });
        return;
      }
      const { team, companies } = (await res.json()) as { team: SuperUser | null; companies: Company[] };
      if (team) {
        const support = savedSupport();
        set({ ...EMPTY, companies, superUser: team, userType: team.role === 'support' ? 'support' : 'super_admin', support, activeTenantSchema: support?.schema_name ?? null, noAccess: null });
        return;
      }
      const chosen = companies.length === 1 ? companies[0] : companies.find((c) => c.schema_name === sessionStorage.getItem(COMPANY_KEY));
      set({
        ...EMPTY, companies, profile: chosen?.profile ?? null, userType: chosen ? typeOf(chosen.profile.role) : null, activeTenantSchema: chosen?.schema_name ?? null,
        noAccess: companies.length ? null : 'This account does not have access to any company. Ask your manager to add you or make you active again.',
      });
    })().finally(() => { loadingFor = null; });
    loadingFor = { id: session.user.id, done: work };
    return work;
  };

  return {
    ...EMPTY, session: null, user: null, loading: true, isRecoveryMode: false, linkProblem: null, noAccess: null,

    setSuperUser: (superUser) => set({ superUser }),
    clearProblems: () => set({ linkProblem: null, noAccess: null }),
    setSupport: (support) => {
      if (support) sessionStorage.setItem(SUPPORT_KEY, JSON.stringify(support)); else sessionStorage.removeItem(SUPPORT_KEY);
      set({ support, activeTenantSchema: support?.schema_name ?? null });
    },

    initialize: async () => {
      try {
        const link = readEmailLink();
        if (link.recovery) sessionStorage.setItem(RECOVERY_KEY, '1'); // survives a reload, so the step cannot be skipped
        set({ isRecoveryMode: sessionStorage.getItem(RECOVERY_KEY) === '1', linkProblem: link.problem });
        const supabase = getSupabaseClient();
        if (!listening) {
          listening = true;
          // Supabase holds its login lock while this runs, so anything slow happens just after
          supabase.auth.onAuthStateChange((event, session) => {
            const before = get().session?.user.id;
            set({ session, user: session?.user ?? null });
            if (event === 'PASSWORD_RECOVERY') { sessionStorage.setItem(RECOVERY_KEY, '1'); set({ isRecoveryMode: true }); }
            if (event === 'SIGNED_IN' && session && session.user.id !== before) setTimeout(() => void loadAccess(session), 0);
            if (event === 'SIGNED_OUT') set({ ...EMPTY });
          });
        }
        await Promise.race([
          (async () => {
            const { data: { session } } = await supabase.auth.getSession();
            if (!session) return;
            set({ session, user: session.user });
            await loadAccess(session);
          })(),
          new Promise<void>((r) => setTimeout(r, 12_000)),
        ]);
      } catch (e) {
        console.warn('Sign-in could not start:', message(e));
      } finally {
        if (get().isRecoveryMode && !get().session) { sessionStorage.removeItem(RECOVERY_KEY); set({ isRecoveryMode: false }); }
        set({ loading: false });
      }
    },

    signIn: async (email, password) => {
      try {
        sessionStorage.removeItem(RECOVERY_KEY);
        set({ isRecoveryMode: false, linkProblem: null, noAccess: null });
        const { data, error } = await getSupabaseClient().auth.signInWithPassword({ email, password });
        if (error) return { error: /invalid login/i.test(error.message) ? 'The email or password is not right.' : /not confirmed/i.test(error.message) ? 'Use the link in your invite email first to choose a password.' : error.message };
        if (data.session) await loadAccess(data.session);
        const denied = get().noAccess;
        if (denied) { await get().signOut(); return { error: denied }; }
        return { error: null };
      } catch (e) { return { error: message(e) }; }
    },

    signOut: async () => {
      // "local" ends this browser only, so signing out at home does not close the shop's screen
      try { await getSupabaseClient().auth.signOut({ scope: 'local' }); } catch (e) { console.warn('Sign out:', message(e)); }
      for (const k of [SUPPORT_KEY, COMPANY_KEY, RECOVERY_KEY, ...POS_KEYS]) sessionStorage.removeItem(k);
      set({ ...EMPTY, session: null, user: null, isRecoveryMode: false });
    },

    logout: async () => {
      await get().signOut();
      window.location.href = window.posDesktop ? '/pos/access' : '/';
    },

    changePassword: async (password) => {
      try {
        const { error } = await getSupabaseClient().auth.updateUser({ password });
        if (error) return { error: error.message };
        await fetch('/api/me/password-changed', { method: 'POST', headers: { Authorization: `Bearer ${get().session?.access_token ?? ''}` } });
        const profile = get().profile;
        if (profile) set({ profile: { ...profile, requires_password_change: false } });
        return { error: null };
      } catch (e) { return { error: message(e) }; }
    },

    requestReset: async (email) => {
      try {
        const res = await fetch('/api/auth/forgot-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
        return { error: res.ok ? null : (await res.json().catch(() => null))?.error || 'Not sent. Try again.' };
      } catch { return { error: 'No connection. Check the internet and try again.' }; }
    },

    finishReset: async (password) => {
      try {
        const supabase = getSupabaseClient();
        const { error } = await supabase.auth.updateUser({ password });
        if (error) return { error: /session/i.test(error.message) ? 'That link has expired. Ask for a new one.' : error.message };
        await fetch('/api/me/password-changed', { method: 'POST', headers: { Authorization: `Bearer ${get().session?.access_token ?? ''}` } }).catch(() => null);
        await supabase.auth.signOut({ scope: 'global' }).catch(() => null); // whoever knew the old password is out everywhere
        await get().signOut();
        return { error: null };
      } catch (e) { return { error: message(e) }; }
    },

    openCompany: (schema) => {
      const c = get().companies.find((x) => x.schema_name === schema);
      if (!c) return null;
      sessionStorage.setItem(COMPANY_KEY, schema);
      set({ profile: c.profile, userType: typeOf(c.profile.role), activeTenantSchema: schema });
      return c;
    },
  };
});

/** Where someone belongs after signing in. */
export function homeFor(s: Pick<AuthState, 'userType' | 'companies' | 'activeTenantSchema' | 'profile'>): string | null {
  if (s.userType === 'super_admin' || s.userType === 'support') return '/admin/dashboard';
  if (s.userType === 'tenant_user') return '/pos/access'; // tills open with a PIN
  if (s.userType === 'tenant_admin') { const c = s.companies.find((x) => x.schema_name === s.activeTenantSchema); return c ? `/app/${c.slug}/dashboard` : null; }
  return s.companies.length > 1 ? '/tenant-select' : null;
}
