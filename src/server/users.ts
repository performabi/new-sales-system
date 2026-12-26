// Staff accounts for one company. Every action first proves that the target
// belongs to the caller's company, because the auth accounts are shared.
import { getAdminClient, HttpError, type AuthEnv } from './apiAuth.js';
import { findLogin, passwordProblem, sendAccessEmail, siteUrl } from './account.js';
import { checkPlanLimit, isShared, SHARED } from './platform.js';
import { hashPin, pinError, pinInUse, type Actor } from './access.js';

const ROLES = ['user', 'admin', 'super_user'];

function checkRole(actor: Actor, role: unknown) {
  if (!ROLES.includes(String(role))) throw new HttpError(400, 'Unknown role');
  if (role === 'super_user' && actor.role === 'admin') throw new HttpError(403, 'Only the main account holder can do this');
}

async function target(env: AuthEnv, actor: Actor, id: string) {
  const { data } = await getAdminClient(env, actor.schema).from('users').select('user_id, email, role, is_active').eq('user_id', id).maybeSingle();
  if (!data) throw new HttpError(404, 'User not found');
  checkRole(actor, data.role);
  return data;
}

export async function handleUsers(env: AuthEnv, req: any, res: any, actor: Actor, path: string[], method: string, body: any) {
  const db = getAdminClient(env, actor.schema);
  const auth = getAdminClient(env).auth;
  const redirectTo = siteUrl(req);
  const id = path[1];

  if (!id && method === 'GET') {
    const { data, error } = await db.from('users').select('user_id, email, username, full_name, role, is_active, requires_password_change, assigned_store_id, created_at, created_by, stores!assigned_store_id(name)').order('full_name');
    if (error) throw new HttpError(400, error.message);
    return res.json(data);
  }

  if (id === 'create' && method === 'POST') {
    const { username, full_name, role, pin, assigned_store_id } = body;
    const email = String(body.email || '').trim().toLowerCase();
    if (!email || !username || !full_name) throw new HttpError(400, 'email, username and full_name are required');
    checkRole(actor, role);
    await checkPlanLimit(env, actor.schema, 'users');
    const bad = pinError(pin, role);
    if (bad) throw new HttpError(400, bad);
    if (await pinInUse(env, actor.schema, String(pin))) throw new HttpError(400, 'This PIN is already in use by another user in this tenant');

    const existing = await findLogin(env, email);
    let uid: string; let invited = false;
    if (existing) {
      uid = existing.id;
      const { data: row } = await db.from('users').select('user_id').eq('user_id', uid).maybeSingle();
      if (row) throw new HttpError(409, 'User is already a member of this tenant');
    } else {
      const { data, error } = await auth.admin.inviteUserByEmail(email, { data: { full_name }, redirectTo });
      if (error || !data?.user) throw new HttpError(400, error?.message || 'Failed to create auth user.');
      uid = data.user.id; invited = true;
    }
    const { error } = await db.from('users').insert({
      user_id: uid, email, username, full_name, role, pin_hash: hashPin(String(pin)), is_active: true,
      assigned_store_id: assigned_store_id || null, created_by: actor.role === 'super_admin' ? null : actor.uid,
    });
    if (error) {
      if (!existing) await auth.admin.deleteUser(uid);
      throw new HttpError(400, error.message);
    }
    // A login that was invited before but never used gets its invite again
    if (existing) { const { data } = await auth.admin.getUserById(uid); if (!(data?.user as any)?.confirmed_at) { await sendAccessEmail(env, req, uid); invited = true; } }
    return res.json({ success: true, user_id: uid, linked: !!existing, invited });
  }

  if (!id) throw new HttpError(404, 'Route not found');
  const user = await target(env, actor, id);

  if (path[2] === 'reset-password' && method === 'PUT') {
    const badPassword = passwordProblem(body.newPassword);
    if (badPassword) throw new HttpError(400, badPassword);
    if (await isShared(env, id, actor.schema)) throw new HttpError(403, SHARED);
    const { error } = await auth.admin.updateUserById(id, { password: String(body.newPassword) });
    if (error) throw new HttpError(400, error.message);
    await db.from('users').update({ requires_password_change: true }).eq('user_id', id);
    return res.json({ success: true });
  }

  if (path[2] === 'resend-invite' && method === 'PUT') {
    if (!user.is_active) throw new HttpError(400, 'This person is not active. Make them active first.');
    return res.json({ success: true, method: await sendAccessEmail(env, req, id) });
  }

  if (path[2]) throw new HttpError(404, 'Route not found');

  if (method === 'PUT') {
    const { username, full_name, role, is_active, pin, password } = body;
    if (role !== undefined) checkRole(actor, role);
    if (id === actor.uid && ((role !== undefined && role !== user.role) || is_active === false)) throw new HttpError(400, 'You cannot change your own role or deactivate yourself');
    if (is_active === true && !user.is_active) await checkPlanLimit(env, actor.schema, 'users');
    const update: Record<string, unknown> = { username, full_name, role, is_active };
    if (pin) {
      const bad = pinError(pin, role || user.role);
      if (bad) throw new HttpError(400, bad);
      if (await pinInUse(env, actor.schema, String(pin), id)) throw new HttpError(400, 'This PIN is already in use by another user in this tenant');
      update.pin_hash = hashPin(String(pin));
    }
    const email = body.email ? String(body.email).trim().toLowerCase() : null;
    const login: Record<string, string> = {};
    if (email && email !== String(user.email || '').toLowerCase()) login.email = email;
    if (password) {
      const badPassword = passwordProblem(password);
      if (badPassword) throw new HttpError(400, badPassword);
      login.password = String(password);
    }
    if (Object.keys(login).length) {
      if (id !== actor.uid && (await isShared(env, id, actor.schema))) throw new HttpError(403, SHARED);
      const { error } = await auth.admin.updateUserById(id, login);
      if (error) throw new HttpError(400, error.message);
      if (login.email) update.email = login.email;
    }
    if ('assigned_store_id' in body) update.assigned_store_id = body.assigned_store_id || null;
    for (const k of Object.keys(update)) if (update[k] === undefined) delete update[k];
    if (Object.keys(update).length) {
      const { error } = await db.from('users').update(update).eq('user_id', id);
      if (error) throw new HttpError(400, error.message);
    }
    return res.json({ success: true });
  }

  if (method === 'DELETE') {
    if (id === actor.uid) throw new HttpError(400, 'You cannot delete yourself');
    if (await isShared(env, id, actor.schema)) {
      const { error } = await db.from('users').delete().eq('user_id', id); // leave their other company alone
      if (error) throw new HttpError(400, error.message);
    } else {
      const { error } = await auth.admin.deleteUser(id);
      if (error) throw new HttpError(400, error.message);
    }
    return res.json({ success: true });
  }
  throw new HttpError(404, 'Route not found');
}
