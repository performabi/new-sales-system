// Who may do what. Every tenant request passes through authorizeTenant() and
// routeAllowed(); anything not listed for staff needs a manager.
import { getAdminClient, HttpError, verifyPin, hashPin, isPosLoginThrottled, pinThrottleKey, recordPosAttempt, requestIp, type AuthEnv, type Identity } from './apiAuth.js';

import { supportSession } from './platform.js';

export type Role = 'user' | 'admin' | 'super_user' | 'super_admin';

export interface Actor {
  uid: string | null;
  name: string | null;
  role: Role;
  schema: string;
  /** Staff are tied to one store. Managers have none and may use any. */
  storeId: string | null;
  via: 'jwt' | 'pos' | 'device';
  deviceId: string | null;
  tenantId?: string;
  /** The Performa BI team, inside a company through an open support session */
  support?: boolean;
  readOnly?: boolean;
}

export const isManager = (role: string) => role === 'admin' || role === 'super_user' || role === 'super_admin';

export async function assertTenant(env: AuthEnv, schema: string): Promise<{ tenant_id: string; name: string; slug: string; schema_name: string }> {
  const { data, error } = await getAdminClient(env, 'public').from('tenants')
    .select('tenant_id, name, slug, schema_name').eq('schema_name', schema).eq('is_active', true).maybeSingle();
  if (error) throw new HttpError(500, 'Could not check the company');
  if (!data) throw new HttpError(404, 'Tenant not found');
  return data as any;
}

/** Membership comes from the company's own users table, never from the user's editable profile. */
export async function authorizeTenant(env: AuthEnv, identity: Identity, schema: string, staffHeader?: string): Promise<Actor> {
  const tenant = await assertTenant(env, schema);
  const denied = () => new HttpError(403, 'Not a member of this tenant');
  const users = () => getAdminClient(env, schema).from('users').select('user_id, full_name, role, is_active, assigned_store_id');

  if (identity.kind === 'device') {
    if (identity.device.schema_name !== schema) throw denied();
    let uid: string | null = null; let name: string | null = null;
    if (staffHeader && /^[0-9a-f-]{36}$/i.test(staffHeader)) {
      const { data } = await users().eq('user_id', staffHeader).eq('is_active', true).maybeSingle();
      uid = data?.user_id ?? null; name = data?.full_name ?? null;
    }
    // A till is never more than staff. Manager actions need a manager's PIN.
    return { uid, name, role: 'user', schema, storeId: identity.device.store_id, via: 'device', deviceId: identity.device.device_id };
  }

  if (identity.kind === 'pos') {
    // A browser till is never more than staff, the same as an installed till.
    const p = identity.payload;
    if (p.schema !== schema || !p.store_id) throw denied();
    const { data } = await users().eq('user_id', p.uid).maybeSingle();
    if (!data?.is_active || (!isManager(data.role) && data.assigned_store_id !== p.store_id)) throw denied();
    return { uid: p.uid, name: data.full_name, role: 'user', schema, storeId: p.store_id, via: 'pos', deviceId: null };
  }
  const uid = identity.user.id;
  const { data } = await users().eq('user_id', uid).maybeSingle();
  if (!data || !data.is_active) {
    const s = await supportSession(env, uid, schema);
    if (!s) throw denied();
    return { uid, name: `${s.name} (Performa BI)`, role: 'super_admin', schema, storeId: null, via: 'jwt', deviceId: null, tenantId: tenant.tenant_id, support: true, readOnly: s.role !== 'super_admin' };
  }
  return {
    uid, name: data.full_name, role: data.role as Role, schema,
    storeId: isManager(data.role) ? null : data.assigned_store_id ?? 'none',
    via: 'jwt', deviceId: null,
  };
}

// Method + path a till operator (role "user") may call. Everything else needs a manager.
const STAFF: Array<[string, RegExp]> = [
  ['POST', /^pos\/(open|login)$/], ['GET', /^plu$/], ['GET', /^plu\/ean\/[^/]+$/], ['GET', /^plu_categories$/], ['GET', /^item-sizing$/], ['GET', /^settings\/labels$/],
  ['GET', /^settings\/(currency|devices|receipt|loyalty-cashback-percent|scale-label)$/],
  ['GET', /^checklists$/], ['GET', /^purchase-orders\/pending$/], ['POST', /^purchase-orders\/receive$/],
  ['GET', /^pos\/clock-status$/], ['POST', /^pos\/clock-in$/], ['PUT', /^pos\/clock-out$/],
  ['GET', /^loyalty-cards\/lookup\/[^/]+$/], ['GET', /^loyalty-notifications\/unseen$/],
  ['GET', /^sales$/], ['POST', /^sales\/create$/], ['POST', /^sales\/void$/],
  ['POST', /^sales\/refund$/], ['GET', /^sales\/receipt\/[^/]+$/], ['GET', /^cash-ups\/now$/], ['POST', /^cash-ups\/(movement|close)$/],
];
const DEVICE_ONLY = /^tills\/(bundle|sync)$/;

export function routeAllowed(actor: Actor, method: string, path: string): boolean {
  if (DEVICE_ONLY.test(path)) return actor.via === 'device';
  if (actor.readOnly && method !== 'GET') return false;
  if (isManager(actor.role)) return true;
  return STAFF.some(([m, re]) => m === method && re.test(path));
}

/** Staff can only touch their own store. Returns the store to use. */
export function scopeStore(actor: Actor, requested: unknown): string | null {
  const wanted = typeof requested === 'string' && requested ? requested : null;
  if (!actor.storeId) return wanted;
  if (wanted && wanted !== actor.storeId) throw new HttpError(403, 'You can only work in your own store');
  return actor.storeId;
}

export interface PinUser { user_id: string; full_name: string; role: Role; assigned_store_id: string | null }

/** Identify an active member of staff by PIN, with guess limiting per company and place. */
export async function staffByPin(env: AuthEnv, req: any, schema: string, pin: unknown, source?: string): Promise<PinUser> {
  if (!/^\d{4,8}$/.test(String(pin ?? ''))) throw new HttpError(400, 'PIN must be 4-8 digits');
  const ip = requestIp(req);
  const key = pinThrottleKey(schema, source || ip);
  if (await isPosLoginThrottled(env, key)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
  const db = getAdminClient(env, schema);
  const { data } = await db.from('users').select('user_id, full_name, role, assigned_store_id, pin_hash').eq('is_active', true);
  for (const u of data || []) {
    const check = verifyPin(String(pin), u.pin_hash);
    if (!check.ok) continue;
    if (check.upgradedHash) await db.from('users').update({ pin_hash: check.upgradedHash }).eq('user_id', u.user_id);
    await recordPosAttempt(env, key, true, ip);
    return { user_id: u.user_id, full_name: u.full_name, role: u.role, assigned_store_id: u.assigned_store_id };
  }
  await recordPosAttempt(env, key, false, ip);
  throw new HttpError(401, 'Invalid PIN');
}

export async function pinInUse(env: AuthEnv, schema: string, pin: string, exceptUser?: string): Promise<boolean> {
  const { data } = await getAdminClient(env, schema).from('users').select('user_id, pin_hash').not('pin_hash', 'is', null);
  return (data || []).some((u: any) => u.user_id !== exceptUser && verifyPin(pin, u.pin_hash).ok);
}

export const MANAGER_PIN_MIN = 6;
export function pinError(pin: unknown, role: string): string | null {
  if (!/^\d{4,8}$/.test(String(pin ?? ''))) return 'PIN must be 4-8 digits';
  if (isManager(role) && String(pin).length < MANAGER_PIN_MIN) return `Managers need a PIN of at least ${MANAGER_PIN_MIN} digits`;
  return null;
}
export { hashPin };
