// Signing in, forgotten passwords and invites. Who counts as registered is always
// decided from the staff lists in the database, never from the login's own profile.
import { createClient } from '@supabase/supabase-js';
import { getAdminClient, HttpError, isPosLoginThrottled, recordPosAttempt, requestIp, type AuthEnv, type Identity } from './apiAuth.js';
import { recordError } from './errors.js';
import { passwordProblem as problem } from '../lib/password.js';

export const passwordProblem = (p: unknown) => problem(String(p ?? ''));

/** Where links in emails lead. Fixed by the server, so a request can never point them elsewhere. */
export function siteUrl(req: any): string | undefined {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, '');
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return process.env.VERCEL ? undefined : req.headers?.origin;
}

export async function findLogin(env: AuthEnv, email: string): Promise<{ id: string; email: string; active: boolean } | null> {
  const { data, error } = await getAdminClient(env, 'public').rpc('find_login', { p_email: email });
  if (error) throw new HttpError(500, 'Could not look up that email');
  return data as any;
}

/** A first invite if they have never signed in, otherwise a link to choose a new password. */
export async function sendAccessEmail(env: AuthEnv, req: any, userId: string): Promise<'invite' | 'recovery'> {
  const { data } = await getAdminClient(env).auth.admin.getUserById(userId);
  const u: any = data?.user;
  if (!u?.email) throw new HttpError(404, 'User not found');
  if (!u.confirmed_at) {
    const { error } = await getAdminClient(env).auth.admin.inviteUserByEmail(u.email, { data: u.user_metadata || {}, redirectTo: siteUrl(req) });
    if (error) throw new HttpError(400, error.message);
    return 'invite';
  }
  await sendReset(env, req, u.email);
  return 'recovery';
}

async function sendReset(env: AuthEnv, req: any, email: string) {
  const anon = createClient(env.supabaseUrl, env.anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { error } = await anon.auth.resetPasswordForEmail(email, { redirectTo: siteUrl(req) });
  if (error) throw new HttpError(400, error.message);
}

/**
 * Sends a reset link only to people who are registered and active in an active company
 * (or in the Performa BI team). The answer and its timing are the same for everyone,
 * so the page cannot be used to find out who has an account.
 */
export async function forgotPassword(env: AuthEnv, req: any, body: any) {
  const email = String(body.email || '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address');
  const ip = requestIp(req); const byIp = `forgot-ip:${ip || 'unknown'}`; const byEmail = `forgot:${email}`;
  if (await isPosLoginThrottled(env, byIp, 10, false)) throw new HttpError(429, 'Too many requests. Try again in 15 minutes.');
  const started = Date.now();
  await recordPosAttempt(env, byIp, true, ip);
  try {
    // At most three emails to one person in 15 minutes, however many are asked for
    if (!(await isPosLoginThrottled(env, byEmail, 3, false))) {
      const login = await findLogin(env, email);
      if (login?.active) { await recordPosAttempt(env, byEmail, true, ip); await sendReset(env, req, login.email); }
    }
  } catch (e) {
    // The visitor sees the usual answer. The team sees the fault in Admin, Health.
    await recordError(env, '', 'POST auth/forgot-password', `Reset email not sent: ${(e as Error).message}`);
  }
  await new Promise((r) => setTimeout(r, Math.max(0, 1500 - (Date.now() - started))));
  return { success: true };
}

/** Everything the signed-in person may open. */
export async function myAccess(env: AuthEnv, identity: Identity) {
  if (identity.kind !== 'jwt') throw new HttpError(403, 'Sign in to head office first');
  const { data, error } = await getAdminClient(env, 'public').rpc('my_access', { p_user: identity.user.id });
  if (error) throw new HttpError(500, 'Your account could not be loaded');
  return data;
}

export async function passwordWasChanged(env: AuthEnv, identity: Identity) {
  if (identity.kind !== 'jwt') throw new HttpError(403, 'Sign in to head office first');
  const { error } = await getAdminClient(env, 'public').rpc('password_was_changed', { p_user: identity.user.id });
  if (error) throw new HttpError(500, error.message);
  return { success: true };
}

/** Changing a password while signed in needs the current one, in case the screen was left open. */
export async function changeOwnPassword(env: AuthEnv, identity: Identity, body: any) {
  if (identity.kind !== 'jwt') throw new HttpError(403, 'Sign in to head office first');
  const bad = passwordProblem(body.new_password);
  if (bad) throw new HttpError(400, bad);
  const key = `password:${identity.user.id}`;
  if (await isPosLoginThrottled(env, key, 5)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
  const anon = createClient(env.supabaseUrl, env.anonKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const { error: wrong } = await anon.auth.signInWithPassword({ email: identity.user.email, password: String(body.current_password || '') });
  await recordPosAttempt(env, key, !wrong);
  if (wrong) throw new HttpError(400, 'Your current password is not right');
  const { error } = await getAdminClient(env).auth.admin.updateUserById(identity.user.id, { password: String(body.new_password) });
  if (error) throw new HttpError(400, error.message);
  return passwordWasChanged(env, identity);
}
