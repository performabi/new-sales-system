// Installed tills: pairing, reference data, uploads, and the device catalogue.
import crypto from 'crypto';
import { getAdminClient, HttpError, isPosLoginThrottled, recordPosAttempt, requestIp, sha256, type AuthEnv } from './apiAuth.js';
import { assertTenant, type Actor } from './access.js';
import { tillRelease } from './platform.js';
import { labelFormat, labelSettings, receiptDesign } from './shop.js';

export const DEVICE_KINDS = ['scale', 'printer', 'drawer', 'scanner'] as const;
type Kind = (typeof DEVICE_KINDS)[number];
const DEFAULT_PROFILE: Record<Kind, string> = { scale: 'digi-ds782', printer: 'partner-rp630', drawer: 'drawer-via-printer', scanner: 'scanner-keyboard' };
const DEFAULT_ON: Record<Kind, boolean> = { scale: false, printer: false, drawer: false, scanner: true };

export async function deviceProfiles(env: AuthEnv, all = false) {
  let q = getAdminClient(env, 'public').from('device_profiles').select('*').order('kind').order('name');
  if (!all) q = q.eq('is_active', true);
  const { data, error } = await q;
  if (error) throw new HttpError(400, error.message);
  return data || [];
}

/** Saved settings hold only on/off + a catalogue id, so catalogue fixes reach every shop. */
export async function readDeviceConfig(env: AuthEnv, schema: string, storeId: string) {
  const { data } = await getAdminClient(env, schema).from('system_settings').select('value').eq('key', `devices_${storeId}`).maybeSingle();
  const saved: any = data?.value || {};
  const profiles = await deviceProfiles(env, true);
  const out: Record<string, unknown> = {};
  for (const kind of DEVICE_KINDS) {
    const s = saved[kind] || (kind === 'scanner' ? saved.barcodeScanner : null) || {};
    // Settings saved before the catalogue existed
    const legacy = kind === 'scale' && s.protocol && s.protocol !== 'ds782' ? 'scale-ascii' : DEFAULT_PROFILE[kind];
    const p = profiles.find((x) => x.profile_id === (s.profile_id || legacy)) || profiles.find((x) => x.profile_id === DEFAULT_PROFILE[kind]);
    out[kind] = { enabled: s.enabled ?? DEFAULT_ON[kind], profile_id: p?.profile_id ?? DEFAULT_PROFILE[kind], name: p?.name ?? '', config: p?.config ?? {} };
  }
  return out;
}

export async function saveDeviceConfig(env: AuthEnv, schema: string, storeId: string, config: any) {
  const profiles = await deviceProfiles(env, true);
  const value: Record<string, unknown> = {};
  for (const kind of DEVICE_KINDS) {
    const s = config?.[kind];
    if (!s) continue;
    if (!profiles.some((p) => p.kind === kind && p.profile_id === s.profile_id)) throw new HttpError(400, `Choose a ${kind} from the list`);
    value[kind] = { enabled: !!s.enabled, profile_id: s.profile_id };
  }
  const { error } = await getAdminClient(env, schema).from('system_settings')
    .upsert({ key: `devices_${storeId}`, value, updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) throw new HttpError(400, error.message);
}

export async function saveDeviceProfile(env: AuthEnv, body: any) {
  const { profile_id, kind, name, config, is_active } = body;
  if (!/^[a-z0-9-]{3,60}$/.test(String(profile_id || ''))) throw new HttpError(400, 'The id may only use lowercase letters, numbers and hyphens');
  if (!DEVICE_KINDS.includes(kind) || !String(name || '').trim()) throw new HttpError(400, 'Kind and name are required');
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new HttpError(400, 'Settings must be a JSON object');
  if (kind === 'scale' && config.protocol === 'custom') {
    try { new RegExp(String(config.regex || '')); } catch { throw new HttpError(400, 'The weight pattern is not valid'); }
    if (!config.regex) throw new HttpError(400, 'A custom scale needs a weight pattern');
  }
  const { data, error } = await getAdminClient(env, 'public').from('device_profiles')
    .upsert({ profile_id, kind, name: String(name).trim(), config, is_active: is_active !== false, updated_at: new Date().toISOString() }).select().single();
  if (error) throw new HttpError(400, error.message);
  return data;
}

// ---------------- pairing ----------------

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const cleanCode = (c: unknown) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export async function activateTill(env: AuthEnv, req: any, body: any) {
  const key = `pair:${requestIp(req) || 'unknown'}`;
  if (await isPosLoginThrottled(env, key)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
  const pub = getAdminClient(env, 'public');
  const now = new Date().toISOString();
  // Claiming is one conditional update, so a code can never be used twice.
  const { data: code } = await pub.from('pos_pair_codes').update({ used_at: now })
    .eq('code_hash', sha256(cleanCode(body.code))).is('used_at', null).gt('expires_at', now).select('*').maybeSingle();
  await recordPosAttempt(env, key, !!code, requestIp(req));
  if (!code) throw new HttpError(401, 'That code is wrong, already used or expired');
  const tenant = await assertTenant(env, code.schema_name);
  const token = crypto.randomBytes(32).toString('base64url');
  const { data: device, error } = await pub.from('pos_devices').insert({
    tenant_id: code.tenant_id, schema_name: code.schema_name, store_id: code.store_id, name: code.name,
    token_hash: sha256(token), app_version: String(body.app_version || '').slice(0, 20) || null, last_seen_at: now,
  }).select('device_id, name').single();
  if (error) throw new HttpError(500, 'Could not register the till');
  return { device_token: token, device_id: device.device_id, name: device.name, tenant_name: tenant.name };
}

export async function handleTills(env: AuthEnv, _req: any, res: any, actor: Actor, path: string[], method: string, body: any) {
  const pub = getAdminClient(env, 'public');
  const db = getAdminClient(env, actor.schema);

  if (!path[1] && method === 'GET') {
    const { data, error } = await pub.from('pos_devices')
      .select('device_id, store_id, name, app_version, pending_count, problem_count, created_at, last_seen_at, last_sync_at, revoked_at')
      .eq('schema_name', actor.schema).order('created_at', { ascending: false });
    if (error) throw new HttpError(400, error.message);
    return res.json(data);
  }

  if (path[1] === 'pair-code' && method === 'POST') {
    const name = String(body.name || '').trim().slice(0, 60);
    if (!name) throw new HttpError(400, 'Give the till a name');
    const { data: store } = await db.from('stores').select('store_id').eq('store_id', body.store_id).maybeSingle();
    if (!store) throw new HttpError(400, 'Store not found in this tenant');
    const tenant = await assertTenant(env, actor.schema);
    const raw = Array.from({ length: 10 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
    const expires_at = new Date(Date.now() + 15 * 60_000).toISOString();
    const { error } = await pub.from('pos_pair_codes').insert({ code_hash: sha256(raw), tenant_id: tenant.tenant_id, schema_name: actor.schema, store_id: store.store_id, name, expires_at });
    if (error) throw new HttpError(400, error.message);
    return res.json({ code: `${raw.slice(0, 5)}-${raw.slice(5)}`, expires_at });
  }

  if (path[1] && path[2] === 'revoke' && method === 'POST') {
    const { data } = await pub.from('pos_devices').update({ revoked_at: new Date().toISOString() })
      .eq('device_id', path[1]).eq('schema_name', actor.schema).is('revoked_at', null).select('name').maybeSingle();
    if (!data) throw new HttpError(404, 'Till not found');
    await db.from('logbook').insert({ entity: 'Till', entity_label: data.name, field: 'access', old_value: 'active', new_value: 'disconnected', username: actor.name || 'system' });
    return res.json({ success: true });
  }

  if (path[1] === 'bundle' && method === 'GET') return res.json(await bundle(env, actor));
  if (path[1] === 'sync' && method === 'POST') return res.json(await sync(env, actor, body));
  throw new HttpError(404, 'Route not found');
}

async function everything(q: any): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q.range(from, from + 999);
    if (error) throw new HttpError(500, error.message);
    out.push(...(data || []));
    if ((data || []).length < 1000) return out;
  }
}

/** Everything one till needs to trade without the internet, and nothing about other stores. */
async function bundle(env: AuthEnv, actor: Actor) {
  const db = getAdminClient(env, actor.schema);
  const storeId = actor.storeId!;
  await db.schema('public').rpc('apply_due_plu_changes', { p_schema: actor.schema });
  const tenant = await assertTenant(env, actor.schema);
  const [store, plu, categories, users, settings, scheduled, cards, devices, label, update, labels] = await Promise.all([
    db.from('stores').select('store_id, name, address, postcode, vat_number, store_number, is_active').eq('store_id', storeId).maybeSingle().then((r) => r.data),
    everything(db.from('plu').select('*').order('plu_number').order('plu_id')),
    everything(db.from('plu_categories').select('category_id, name').order('name').order('category_id')),
    everything(db.from('users').select('user_id, username, full_name, role, pin_hash').eq('is_active', true).not('pin_hash', 'is', null)
      .or(`assigned_store_id.eq.${storeId},role.in.(admin,super_user)`).order('user_id')),
    db.from('system_settings').select('key, value').in('key', ['currency', 'loyalty_cashback_percent']).then((r) => r.data || []),
    everything(db.from('plu_scheduled_changes').select('id, plu_id, payload, scheduled_at').is('applied_at', null).order('scheduled_at').order('id')),
    everything(db.from('loyalty_cards').select('card_id, card_number, customer_name, cashback_balance').eq('is_active', true).order('card_id')),
    readDeviceConfig(env, actor.schema, storeId),
    labelFormat(env, actor.schema),
    tillRelease(env),
    labelSettings(env, actor.schema),
  ]);
  if (!store?.is_active) throw new HttpError(403, 'This store is closed');
  await getAdminClient(env, 'public').from('pos_devices').update({ last_seen_at: new Date().toISOString() }).eq('device_id', actor.deviceId!);
  const setting = (k: string) => settings.find((s: any) => s.key === k)?.value;
  return {
    fetched_at: new Date().toISOString(),
    tenant: { name: tenant.name, slug: tenant.slug, schema: actor.schema },
    store: { ...store, ...(await receiptDesign(env, actor.schema, storeId)) }, plu, categories, users, scheduled, cards, devices, label, update, labels,
    currency: setting('currency') || { symbol: '£', code: 'GBP', notes: [50, 20, 10, 5], coins: [2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01] },
    cashback_percent: setting('loyalty_cashback_percent')?.percent ?? 0,
  };
}

type Verdict = { id: string; status: 'ok' | 'rejected' | 'retry'; error?: string; transaction?: any };

/** Only a problem with the sale itself is a rejection. Anything else is tried again later. */
function verdict(id: string, error: { code?: string; message: string } | null): Verdict {
  if (!error) return { id, status: 'ok' };
  return { id, status: /^(P0001|22|23)/.test(error.code || '') ? 'rejected' : 'retry', error: error.message };
}

async function sync(env: AuthEnv, actor: Actor, body: any) {
  const sales: any[] = Array.isArray(body.sales) ? body.sales.slice(0, 100) : [];
  const clock: any[] = Array.isArray(body.clock) ? body.clock.slice(0, 200) : [];
  const pub = getAdminClient(env, 'public');
  const db = getAdminClient(env, actor.schema);
  const out: { sales: Verdict[]; clock: Verdict[] } = { sales: [], clock: [] };

  for (const s of sales) {
    const { data, error } = await pub.rpc('record_sale', {
      p_schema: actor.schema, p: { ...s, strict: false, store_id: actor.storeId, device_id: actor.deviceId },
    });
    out.sales.push({ ...verdict(s?.client_sale_id, error), transaction: data?.transaction });
  }

  for (const e of clock) {
    const at = new Date(e?.at);
    if (Number.isNaN(at.getTime())) { out.clock.push({ id: e?.id, status: 'rejected', error: 'Bad time' }); continue; }
    const when = new Date(Math.min(at.getTime(), Date.now())).toISOString();
    if (e.type === 'in') {
      const { error } = await db.from('staff_timesheets').insert({ store_id: actor.storeId, user_id: e.user_id, clock_in: when, client_in_id: e.id });
      out.clock.push(error?.code === '23505' ? { id: e.id, status: 'ok' } : verdict(e.id, error));
    } else {
      const { data: done } = await db.from('staff_timesheets').select('timesheet_id').eq('client_out_id', e.id).maybeSingle();
      if (done) { out.clock.push({ id: e.id, status: 'ok' }); continue; }
      const { data: open } = await db.from('staff_timesheets').select('timesheet_id').eq('user_id', e.user_id).is('clock_out', null)
        .lte('clock_in', when).order('clock_in', { ascending: false }).limit(1).maybeSingle();
      if (!open) { out.clock.push({ id: e.id, status: 'rejected', error: 'No open clock-in found' }); continue; }
      const { error } = await db.from('staff_timesheets').update({ clock_out: when, client_out_id: e.id }).eq('timesheet_id', open.timesheet_id);
      out.clock.push(verdict(e.id, error));
    }
  }

  const now = new Date().toISOString();
  await pub.from('pos_devices').update({ last_seen_at: now, last_sync_at: now, pending_count: Math.max(0, Number(body.pending_after) || 0), problem_count: Math.max(0, Number(body.problems) || 0), app_version: String(body.app_version || '').slice(0, 20) || null }).eq('device_id', actor.deviceId!);
  return out;
}
