// Tools for the Performa BI team: support access, company health, history,
// errors, plans, team, new companies, backups and till updates.
import { findLogin, passwordProblem, sendAccessEmail, siteUrl } from './account.js';
import { getAdminClient, HttpError, platformRole, type AuthEnv } from './apiAuth.js';

export const SUPPORT_MINUTES = 60;
const UNLIMITED = 999;
const pub = (env: AuthEnv) => getAdminClient(env, 'public');
const must = <T,>(r: { data: T; error: any }): T => { if (r.error) throw new HttpError(400, r.error.message); return r.data; };

export interface Admin { id: string; name: string; role: 'super_admin' | 'support' }

export async function audit(env: AuthEnv, by: { id: string | null; name: string }, action: string, tenantId?: string | null, detail?: string) {
  const { error } = await pub(env).from('admin_audit').insert({ actor_id: by.id, actor_name: by.name, tenant_id: tenantId || null, action, detail: detail?.slice(0, 500) || null });
  if (error) console.error('Admin history:', error.message);
}

/** An open, unexpired support session for this company, or null. */
export async function supportSession(env: AuthEnv, userId: string, schema: string): Promise<{ name: string; role: 'super_admin' | 'support' } | null> {
  const { data } = await pub(env).from('support_sessions').select('session_id, super_users!inner(full_name, role, is_active)')
    .eq('super_user_id', userId).eq('schema_name', schema).is('ended_at', null).gt('expires_at', new Date().toISOString()).limit(1).maybeSingle();
  const su: any = (data as any)?.super_users;
  return su?.is_active ? { name: su.full_name, role: su.role } : null;
}

// ---------------- plan limits ----------------

export async function planOf(env: AuthEnv, schema: string) {
  const { data: t } = await pub(env).from('tenants').select('tenant_id, plan_id').eq('schema_name', schema).maybeSingle();
  if (!t) return null;
  const { data: sub } = await pub(env).from('tenant_subscriptions').select('plan_id, status, ends_at').eq('tenant_id', t.tenant_id).order('created_at', { ascending: false }).limit(1).maybeSingle();
  const id = sub?.plan_id || t.plan_id;
  const { data: plan } = id ? await pub(env).from('plans').select('name, max_stores, max_users').eq('plan_id', id).maybeSingle() : { data: null };
  return { plan, status: sub?.status as string | undefined, ends_at: sub?.ends_at as string | null | undefined };
}

export async function checkPlanLimit(env: AuthEnv, schema: string, what: 'stores' | 'users') {
  const p = await planOf(env, schema);
  const max = p?.plan ? Number(what === 'stores' ? p.plan.max_stores : p.plan.max_users) : UNLIMITED;
  if (max >= UNLIMITED) return;
  const { count } = await getAdminClient(env, schema).from(what).select('*', { count: 'exact', head: true }).eq('is_active', true);
  if ((count ?? 0) >= max) throw new HttpError(403, `Your ${p!.plan!.name} plan includes ${max} active ${max === 1 ? what.slice(0, -1) : what}. Contact Performa BI to add more.`);
}

// ---------------- people ----------------

export const SHARED = 'This login is also used elsewhere, so only its owner can change the email or password. Use "Resend invite" to email them a link.';

/** True when this login is also used by another company or by the platform team. */
export async function isShared(env: AuthEnv, id: string, schema: string): Promise<boolean> {
  if (await platformRole(env, id)) return true;
  const list = must(await pub(env).from('tenants').select('schema_name').neq('schema_name', schema)) as any[];
  const hits = await Promise.all(list.map((t) => getAdminClient(env, t.schema_name).from('users').select('user_id').eq('user_id', id).maybeSingle()));
  return hits.some((h) => h.data);
}

/** Gives someone a login for a company: a new invite, or their existing login. */
async function addMainUser(env: AuthEnv, schema: string, email: string, fullName: string, redirectTo?: string): Promise<'invited' | 'linked'> {
  const auth = getAdminClient(env).auth.admin;
  const existing = await findLogin(env, email);
  let id: string;
  if (existing) {
    id = existing.id;
  } else {
    const { data, error } = await auth.inviteUserByEmail(email, { data: { full_name: fullName }, redirectTo });
    if (error || !data?.user) throw new HttpError(400, error?.message || 'The invite could not be sent');
    id = data.user.id;
  }
  const people = getAdminClient(env, schema);
  const { data: row } = await people.from('users').select('user_id').eq('user_id', id).maybeSingle();
  // info@one.co.uk and info@two.co.uk would both be "info", and usernames are unique in a company
  let username = email.split('@')[0].slice(0, 40);
  if (!row && (await people.from('users').select('user_id').eq('username', username).maybeSingle()).data) username = email.slice(0, 50);
  const { error } = row
    ? await people.from('users').update({ role: 'super_user', is_active: true, email }).eq('user_id', id)
    : await people.from('users').insert({ user_id: id, username, email, full_name: fullName, role: 'super_user', is_active: true });
  if (error) { if (!existing) await auth.deleteUser(id); throw new HttpError(400, error.message); }
  return existing ? 'linked' : 'invited';
}

// ---------------- new company ----------------

const STARTER_CATEGORIES = ['Beef', 'Lamb', 'Pork', 'Poultry', 'Sausages and Burgers', 'Pies and Deli'];

async function provision(env: AuthEnv, me: Admin, body: any, redirectTo?: string) {
  const name = String(body.name || '').trim(); const slug = String(body.slug || '').trim().toLowerCase();
  const email = String(body.admin_email || '').trim().toLowerCase(); const adminName = String(body.admin_name || '').trim();
  if (!name || !slug || !body.plan_id || !email || !adminName) throw new HttpError(400, 'All fields required');
  if (!/^[a-z0-9][a-z0-9_-]{1,59}$/.test(slug)) throw new HttpError(400, 'The web address name may only use lowercase letters, numbers, hyphens and underscores');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address');
  const s = body.store || {};
  const store = { name: String(s.name || '').trim(), address: String(s.address || '').trim(), postcode: String(s.postcode || '').trim(), vat_number: String(s.vat_number || '').trim() };
  if (store.name && (!store.address || !store.postcode)) throw new HttpError(400, 'The first store needs an address and postcode');
  const { data: clash } = await pub(env).from('tenants').select('tenant_id').eq('slug', slug).maybeSingle();
  if (clash) throw new HttpError(400, 'Another company already uses that web address name');
  const plan = must(await pub(env).from('plans').select('trial_days').eq('plan_id', body.plan_id).maybeSingle());
  if (!plan) throw new HttpError(400, 'Choose a plan');

  const tenantId = must(await pub(env).rpc('provision_tenant', { p_tenant_name: name, p_slug: slug, p_plan_id: body.plan_id })) as string;
  const schema = `tenant_${String(tenantId).replace(/-/g, '')}`;
  const warnings: string[] = [];
  await pub(env).from('tenants').update({ legal_name: String(body.legal_name || '').trim() || null, contact_email: email }).eq('tenant_id', tenantId);
  if (plan.trial_days > 0) await pub(env).from('tenant_subscriptions').update({ ends_at: new Date(Date.now() + plan.trial_days * 86_400_000).toISOString() }).eq('tenant_id', tenantId);
  await audit(env, me, 'Company created', tenantId, name);

  // The data API must learn about the new company before anything can be saved in it
  const { error: exposeError } = await pub(env).rpc('expose_company_schemas');
  let ready = false;
  for (let i = 0; i < 12 && !ready; i++) {
    const { error } = await getAdminClient(env, schema).from('stores').select('store_id').limit(1);
    ready = !error;
    if (!ready) await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready) {
    warnings.push(`The company was created, but its data area is not reachable yet${exposeError ? ` (${exposeError.message})` : ''}. In Supabase open Settings, API, Exposed schemas and add ${schema}. Then open the company here to add its main user.`);
    return { tenant_id: tenantId, schema, warnings };
  }
  warnings.push(...(await finishSetup(env, schema, { store, email, adminName, redirectTo })));
  return { tenant_id: tenantId, schema, warnings };
}

async function finishSetup(env: AuthEnv, schema: string, o: { store: any; email: string; adminName: string; redirectTo?: string }): Promise<string[]> {
  const db = getAdminClient(env, schema); const warnings: string[] = [];
  const { count: stores } = await db.from('stores').select('*', { count: 'exact', head: true });
  if (!stores && o.store?.name) {
    const { error } = await db.from('stores').insert({ ...o.store, store_number: '001' });
    if (error) warnings.push(`The first store was not added: ${error.message}`);
  }
  const { count: cats } = await db.from('plu_categories').select('*', { count: 'exact', head: true });
  if (!cats) await db.from('plu_categories').insert(STARTER_CATEGORIES.map((name) => ({ name })));
  const { count: owners } = await db.from('users').select('*', { count: 'exact', head: true }).eq('role', 'super_user');
  if (!owners && o.email) {
    try {
      if ((await addMainUser(env, schema, o.email, o.adminName, o.redirectTo)) === 'linked') warnings.push(`${o.email} already had a login, so it now opens this company too. No new invite was sent.`);
    } catch (e) { warnings.push(`The main user was not added: ${(e as Error).message}`); }
  }
  return warnings;
}

// ---------------- health ----------------

async function health(env: AuthEnv, t: any) {
  const db = getAdminClient(env, t.schema_name);
  const week = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const n = async (q: any) => { const { count, error } = await q; if (error) throw new Error(error.message); return count ?? 0; };
  const head = { count: 'exact' as const, head: true };
  try {
    const [stores, users, products, sales7, review, last, tills, errors, plan] = await Promise.all([
      n(db.from('stores').select('*', head).eq('is_active', true)), n(db.from('users').select('*', head).eq('is_active', true)), n(db.from('plu').select('*', head)),
      n(db.from('sales_transactions').select('*', head).gte('created_at', week).neq('status', 'void')),
      n(db.from('sales_transactions').select('*', head).gte('created_at', week).not('review_reason', 'is', null)),
      db.from('sales_transactions').select('created_at').order('created_at', { ascending: false }).limit(1).maybeSingle().then((r) => r.data?.created_at ?? null),
      pub(env).from('pos_devices').select('device_id, store_id, name, app_version, pending_count, problem_count, last_seen_at, last_sync_at').eq('schema_name', t.schema_name).is('revoked_at', null).order('name').then((r) => r.data || []),
      pub(env).from('server_errors').select('times').eq('schema_name', t.schema_name).gte('last_at', week).then((r) => (r.data || []).reduce((s: number, e: any) => s + e.times, 0)),
      planOf(env, t.schema_name),
    ]);
    const attention: string[] = [];
    const day = Date.now() - 86_400_000;
    for (const x of tills as any[]) {
      if (x.problem_count) attention.push(`${x.name}: ${x.problem_count} sales were refused`);
      if (x.pending_count && Date.parse(x.last_seen_at || 0) < day) attention.push(`${x.name}: ${x.pending_count} sales not sent and not seen for a day`);
      else if (Date.parse(x.last_seen_at || 0) < Date.now() - 3 * 86_400_000) attention.push(`${x.name}: not seen for 3 days`);
    }
    if (review) attention.push(`${review} sales this week need a price or stock check`);
    if (errors) attention.push(`${errors} server errors this week`);
    if (!stores) attention.push('No store yet'); if (!products) attention.push('No products yet');
    if (plan?.status === 'trial' && plan.ends_at) {
      const left = Math.ceil((Date.parse(plan.ends_at) - Date.now()) / 86_400_000);
      if (left <= 7) attention.push(left > 0 ? `Trial ends in ${left} ${left === 1 ? 'day' : 'days'}` : 'Trial has ended');
    }
    return { tenant_id: t.tenant_id, name: t.name, reachable: true, stores, users, products, sales7, review, last_sale: last, tills, errors, trial_ends: plan?.status === 'trial' ? plan.ends_at : null, plan: plan?.plan?.name ?? null, limits: plan?.plan ?? null, attention };
  } catch (e) {
    return { tenant_id: t.tenant_id, name: t.name, reachable: false, tills: [], attention: [`Data area cannot be read: ${(e as Error).message}`] };
  }
}

// ---------------- backups ----------------

// Parents before children, so the same order works for putting data back
const BACKUP: Array<[table: string, key: string]> = [
  ['stores', 'store_id'], ['users', 'user_id'], ['plu_categories', 'category_id'], ['plu', 'plu_id'], ['item_sizing', 'id'], ['system_settings', 'key'],
  ['suppliers', 'supplier_id'], ['supplier_products', 'supplier_product_id'], ['store_checklists', 'checklist_id'], ['plu_scheduled_changes', 'id'],
  ['loyalty_cards', 'card_id'], ['loyalty_notifications', 'notification_id'], ['inventory', 'product_id'], ['purchase_orders', 'po_id'], ['purchase_order_items', 'po_item_id'],
  ['batches', 'batch_id'], ['cash_ups', 'cash_up_id'], ['cash_movements', 'movement_id'], ['sales_transactions', 'transaction_id'], ['sale_items', 'sale_item_id'],
  ['staff_timesheets', 'timesheet_id'], ['logbook', 'id'],
];
const PAGE = 500; // keeps each reply under the hosting size limit

async function backupPage(env: AuthEnv, schema: string, table: string, from: number) {
  const t = BACKUP.find((x) => x[0] === table);
  if (!t) throw new HttpError(400, 'Unknown table');
  let q = getAdminClient(env, schema).from(table).select('*');
  if (table === 'sales_transactions') q = q.order('refund_of', { nullsFirst: true }); // a refund needs its sale first
  if (table === 'sale_items') q = q.order('refund_item_id', { nullsFirst: true });
  const rows = must(await q.order(t[1]).range(from, from + PAGE - 1)) as any[];
  if (table === 'users') for (const r of rows) delete r.pin_hash; // PINs never leave the server
  return { rows, next: rows.length === PAGE ? from + PAGE : null };
}

async function restorePage(env: AuthEnv, schema: string, table: string, rows: any[]) {
  const t = BACKUP.find((x) => x[0] === table);
  if (!t || !Array.isArray(rows) || rows.length > PAGE) throw new HttpError(400, 'That is not a backup from this system');
  if (!rows.length) return 0;
  let use = rows;
  if (table === 'users') {
    // A person can only come back if their login still exists
    use = [];
    for (const r of rows) { const { data } = await getAdminClient(env).auth.admin.getUserById(r.user_id); if (data?.user) use.push({ ...r, pin_hash: null, created_by: null }); }
    if (!use.length) return 0;
  } else {
    // Rows keep their person where that person came back, and lose only the name where not
    const here = new Set((must(await getAdminClient(env, schema).from('users').select('user_id')) as any[]).map((u) => u.user_id));
    if (table === 'staff_timesheets') use = rows.filter((r) => here.has(r.user_id));
    use = use.map((r) => {
      const o = { ...r };
      for (const k of ['created_by', 'staff_user_id', 'received_by']) if (o[k] && table !== 'plu_scheduled_changes' && table !== 'batches' && !here.has(o[k])) o[k] = null;
      return o;
    });
    if (!use.length) return 0;
  }
  must(await getAdminClient(env, schema).from(table).upsert(use, { onConflict: t[1], ignoreDuplicates: true }));
  return use.length;
}

// ---------------- till updates ----------------

export async function tillRelease(env: AuthEnv) {
  const { data } = await pub(env).from('platform_settings').select('value').eq('key', 'till_release').maybeSingle();
  return (data?.value as { version: string; url: string; sha512: string; notes?: string } | null) ?? null;
}

async function saveRelease(env: AuthEnv, me: Admin, b: any) {
  if (!b.version) {
    must(await pub(env).from('platform_settings').delete().eq('key', 'till_release'));
    await audit(env, me, 'Till update withdrawn');
    return null;
  }
  const v = { version: String(b.version).trim(), url: String(b.url || '').trim(), sha512: String(b.sha512 || '').trim().toLowerCase(), notes: String(b.notes || '').trim().slice(0, 300) };
  if (!/^\d+\.\d+\.\d+$/.test(v.version)) throw new HttpError(400, 'The version must look like 1.1.0');
  if (!/^https:\/\/[^\s]+$/.test(v.url)) throw new HttpError(400, 'The download link must start with https://');
  if (!/^[0-9a-f]{128}$/.test(v.sha512)) throw new HttpError(400, 'The checksum must be the 128 characters printed when the installer was built');
  must(await pub(env).from('platform_settings').upsert({ key: 'till_release', value: v, updated_at: new Date().toISOString() }));
  await audit(env, me, 'Till update published', null, `${v.version} ${v.url}`);
  return v;
}

// ---------------- routes ----------------

const OWNER_ONLY = /^admin\/(tenants\/[^/]+\/(backup|restore|demo)|plans|till-release|super-users\/[^/]+)$/;

/** Returns true when it has answered. The older admin routes stay in apiHandler.ts. */
export async function handlePlatform(env: AuthEnv, req: any, res: any, me: Admin, path: string[], method: string, body: any): Promise<boolean> {
  const route = path.join('/');
  const done = (v: unknown) => { res.json(v); return true; };
  const db = pub(env);
  if (me.role !== 'super_admin' && OWNER_ONLY.test(route) && !(method === 'GET' && (route === 'admin/plans' || route === 'admin/till-release'))) throw new HttpError(403, 'Only super admins can do this');
  const tenant = async (id: string) => {
    if (!/^[0-9a-f-]{36}$/i.test(id || '')) throw new HttpError(404, 'Tenant not found');
    const t = must(await db.from('tenants').select('*').eq('tenant_id', id).maybeSingle());
    if (!t) throw new HttpError(404, 'Tenant not found');
    return t as any;
  };

  // Support access: opens a company's head office for an hour, with a reason both sides can see
  if (route === 'admin/support' && method === 'GET') {
    const rows = must(await db.from('support_sessions').select('session_id, tenant_id, schema_name, reason, started_at, expires_at, tenants(name, slug)').eq('super_user_id', me.id).is('ended_at', null).gt('expires_at', new Date().toISOString()));
    return done(rows);
  }
  if (route === 'admin/support/start' && method === 'POST') {
    const t = await tenant(body.tenant_id); const reason = String(body.reason || '').trim().slice(0, 200);
    if (reason.length < 5) throw new HttpError(400, 'Say why you need access. The company can see this.');
    if (!t.is_active) throw new HttpError(400, 'This company is not active');
    await db.from('support_sessions').update({ ended_at: new Date().toISOString() }).eq('super_user_id', me.id).is('ended_at', null);
    const s = must(await db.from('support_sessions').insert({ super_user_id: me.id, tenant_id: t.tenant_id, schema_name: t.schema_name, reason, expires_at: new Date(Date.now() + SUPPORT_MINUTES * 60_000).toISOString() }).select('session_id, expires_at').single()) as any;
    // The company sees it in its own Logbook
    const { error } = await getAdminClient(env, t.schema_name).from('logbook').insert({ entity: 'Support', entity_label: 'Performa BI', field: 'access', old_value: '', new_value: `opened for ${SUPPORT_MINUTES} minutes: ${reason}`, username: `${me.name} (Performa BI)` });
    if (error) throw new HttpError(500, 'Access was not opened because it could not be written to the company Logbook');
    await audit(env, me, 'Support access opened', t.tenant_id, reason);
    return done({ ...s, schema_name: t.schema_name, slug: t.slug, name: t.name, read_only: me.role !== 'super_admin' });
  }
  if (route === 'admin/support/end' && method === 'POST') {
    const ended = must(await db.from('support_sessions').update({ ended_at: new Date().toISOString() }).eq('super_user_id', me.id).is('ended_at', null).select('tenant_id')) as any[];
    for (const s of ended) await audit(env, me, 'Support access closed', s.tenant_id);
    return done({ success: true });
  }

  if (route === 'admin/health' && method === 'GET') {
    const list = must(await db.from('tenants').select('*').eq('is_active', true).order('name')) as any[];
    return done(await Promise.all(list.map((t) => health(env, t))));
  }
  if (path[1] === 'tenants' && path[3] === 'health' && method === 'GET') {
    const t = await tenant(path[2]); const h = await health(env, t);
    const { data: users } = await getAdminClient(env, t.schema_name).from('users').select('user_id, full_name, email, role, is_active, pin_hash, stores!assigned_store_id(name)').order('full_name');
    return done({ ...h, people: (users || []).map((u: any) => ({ user_id: u.user_id, full_name: u.full_name, email: u.email, role: u.role, is_active: u.is_active, has_pin: !!u.pin_hash, store: u.stores?.name ?? null })) });
  }
  if (route === 'admin/errors' && method === 'GET') {
    const rows = must(await db.from('server_errors').select('*').order('last_at', { ascending: false }).limit(200)) as any[];
    const names = new Map((must(await db.from('tenants').select('schema_name, name')) as any[]).map((t) => [t.schema_name, t.name]));
    return done(rows.map((r) => ({ ...r, company: names.get(r.schema_name) ?? null })));
  }
  if (route === 'admin/audit' && method === 'GET') return done(must(await db.from('admin_audit').select('*, tenants(name)').order('at', { ascending: false }).limit(300)));

  // Team
  if (path[1] === 'super-users' && path[2] && path[2] !== 'invite' && method === 'PUT') {
    if (path[2] === me.id) throw new HttpError(400, 'You cannot change your own access. Ask another super admin.');
    const old = must(await db.from('super_users').select('full_name, role, is_active').eq('super_user_id', path[2]).maybeSingle()) as any;
    if (!old) throw new HttpError(404, 'Team member not found');
    const up: any = {};
    if (body.full_name !== undefined) { up.full_name = String(body.full_name).trim(); if (!up.full_name) throw new HttpError(400, 'Enter a name'); }
    if (body.role !== undefined) { if (!['super_admin', 'support'].includes(body.role)) throw new HttpError(400, 'Unknown role'); up.role = body.role; }
    if (body.is_active !== undefined) up.is_active = !!body.is_active;
    must(await db.from('super_users').update(up).eq('super_user_id', path[2]));
    if (up.is_active === false || up.role === 'support') await db.from('support_sessions').update({ ended_at: new Date().toISOString() }).eq('super_user_id', path[2]).is('ended_at', null);
    const changes = Object.keys(up).filter((k) => up[k] !== old[k]).map((k) => `${k.replace('_', ' ')}: ${old[k]} to ${up[k]}`).join(', ');
    if (changes) await audit(env, me, 'Team member changed', null, `${old.full_name}. ${changes}`);
    return done({ success: true });
  }

  // Plans
  if (route === 'admin/plans' && method === 'GET') return done(must(await db.from('plans').select('*').order('price')));
  if (route === 'admin/plans' && method === 'PUT') {
    const v: any = { name: String(body.name || '').trim(), description: String(body.description || '').trim() || null, is_active: body.is_active !== false };
    if (!v.name) throw new HttpError(400, 'Enter a plan name');
    for (const [k, label, whole] of [['price', 'price', false], ['max_stores', 'number of stores', true], ['max_users', 'number of users', true], ['trial_days', 'number of trial days', true]] as const) {
      const x = Number(body[k]);
      if (!Number.isFinite(x) || x < (k.startsWith('max') ? 1 : 0) || (whole && !Number.isInteger(x))) throw new HttpError(400, `Enter a valid ${label}`);
      v[k] = x;
    }
    const q = body.plan_id ? db.from('plans').update(v).eq('plan_id', body.plan_id) : db.from('plans').insert(v);
    const row = must(await q.select().single()) as any;
    await audit(env, me, body.plan_id ? 'Plan changed' : 'Plan added', null, `${v.name}: £${v.price}, ${v.max_stores} stores, ${v.max_users} users, ${v.trial_days} trial days${v.is_active ? '' : ', hidden'}`);
    return done(row);
  }

  if (route === 'admin/till-release') {
    if (method === 'GET') return done(await tillRelease(env));
    if (method === 'PUT') return done(await saveRelease(env, me, body));
  }

  const origin = siteUrl(req);
  if (route === 'admin/provision-tenant' && method === 'POST') return done(await provision(env, me, body, origin));

  // Main user for a company that has none, including someone who already has a login
  if (path[1] === 'tenants' && path[3] === 'main-user' && path.length === 4 && method === 'POST') {
    const t = await tenant(path[2]); const email = String(body.email || '').trim().toLowerCase(); const fullName = String(body.full_name || '').trim();
    if (!email || !fullName) throw new HttpError(400, 'email and full_name required');
    const { count } = await getAdminClient(env, t.schema_name).from('users').select('*', { count: 'exact', head: true }).eq('role', 'super_user');
    if (count) throw new HttpError(400, 'This company already has a main user');
    const how = await addMainUser(env, t.schema_name, email, fullName, origin);
    await audit(env, me, 'Main user added', t.tenant_id, email);
    return done({ success: true, ...(how === 'linked' ? { warning: `${email} already had a login, so it now opens this company too. No email was needed.` } : {}) });
  }
  // The main user is whoever the company's own staff list says it is
  if (path[1] === 'tenants' && path[3] === 'main-user') {
    const t = await tenant(path[2]); const people = getAdminClient(env, t.schema_name).from('users');
    const { data: owner } = await people.select('user_id, email, username, full_name, role, is_active, requires_password_change').eq('role', 'super_user').order('is_active', { ascending: false }).order('created_at').limit(1).maybeSingle();
    if (!owner) throw new HttpError(404, 'No main user found for this tenant');
    if (path.length === 4 && method === 'GET') {
      const { data } = await getAdminClient(env).auth.admin.getUserById(owner.user_id); const u: any = data?.user;
      return done({ ...owner, auth: { confirmed_at: u?.confirmed_at || null, last_sign_in_at: u?.last_sign_in_at || null, invited_at: u?.created_at || null } });
    }
    if (path[4] === 'resend-invite' && method === 'POST') {
      if (!owner.is_active) throw new HttpError(400, 'This person is not active. Make them active first.');
      const how = await sendAccessEmail(env, req, owner.user_id);
      await audit(env, me, 'Access email sent', t.tenant_id, owner.email);
      return done({ success: true, method: how });
    }
    if (body.user_id && body.user_id !== owner.user_id) throw new HttpError(404, 'That person is not the main user of this company');
    if (path.length === 4 && method === 'PUT') {
      const fullName = String(body.full_name || '').trim(); const username = String(body.username || '').trim(); const email = String(body.email || '').trim().toLowerCase();
      if (!fullName || !username || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Name, username and a valid email are required');
      if (email !== String(owner.email || '').toLowerCase()) {
        const other = await findLogin(env, email);
        if (other && other.id !== owner.user_id) {
          const { data } = await getAdminClient(env).auth.admin.getUserById(other.id); const u: any = data?.user;
          res.status(409).json({ error: 'EMAIL_EXISTS', message: 'This email is already registered to another user', existingUser: { id: other.id, email: other.email, full_name: u?.user_metadata?.full_name || '', active: other.active, confirmed_at: u?.confirmed_at || null, last_sign_in_at: u?.last_sign_in_at || null } });
          return true;
        }
        if (await isShared(env, owner.user_id, t.schema_name)) throw new HttpError(403, SHARED);
        const { error } = await getAdminClient(env).auth.admin.updateUserById(owner.user_id, { email });
        if (error) throw new HttpError(400, error.message);
      }
      must(await getAdminClient(env, t.schema_name).from('users').update({ full_name: fullName, username, email, is_active: !!body.is_active }).eq('user_id', owner.user_id));
      await audit(env, me, 'Main user changed', t.tenant_id, `${email}${body.is_active ? '' : ', not active'}`);
      return done({ success: true });
    }
    if (path[4] === 'reassign' && method === 'POST') {
      if (!/^[0-9a-f-]{36}$/i.test(String(body.existing_user_id || ''))) throw new HttpError(400, 'existing_user_id (UUID) required');
      const { data } = await getAdminClient(env).auth.admin.getUserById(body.existing_user_id); const u: any = data?.user;
      if (!u?.email) throw new HttpError(404, 'Existing user not found');
      await addMainUser(env, t.schema_name, u.email.toLowerCase(), u.user_metadata?.full_name || u.email.split('@')[0], origin);
      // Only the old main user of THIS company loses access. Other companies are never touched.
      if (owner.user_id !== u.id) must(await getAdminClient(env, t.schema_name).from('users').update({ is_active: false }).eq('user_id', owner.user_id));
      if (!u.confirmed_at) await sendAccessEmail(env, req, u.id);
      await audit(env, me, 'Main user replaced', t.tenant_id, `${owner.email} by ${u.email}`);
      return done({ success: true, user_id: u.id });
    }
    if (path[4] === 'reset-password' && method === 'POST') {
      const bad = passwordProblem(body.new_password);
      if (bad) throw new HttpError(400, bad);
      if (await isShared(env, owner.user_id, t.schema_name)) throw new HttpError(403, SHARED);
      const { error } = await getAdminClient(env).auth.admin.updateUserById(owner.user_id, { password: String(body.new_password) });
      if (error) throw new HttpError(400, error.message);
      must(await getAdminClient(env, t.schema_name).from('users').update({ requires_password_change: true }).eq('user_id', owner.user_id));
      await audit(env, me, 'Main user password reset', t.tenant_id, owner.email);
      return done({ success: true });
    }
  }

  // Is everything around the code set up properly?
  if (route === 'admin/checks' && method === 'GET') {
    const auth: any = await fetch(`${env.supabaseUrl}/auth/v1/settings`, { headers: { apikey: env.anonKey }, signal: AbortSignal.timeout(5000) }).then((r) => r.json()).catch(() => null);
    return done([
      { name: 'Public sign-up is off', ok: auth ? auth.disable_signup === true : null, fix: 'In Supabase open Authentication, Sign In / Providers, and turn off "Allow new users to sign up". People are only ever added by invite.' },
      { name: 'Links in emails lead to this site', ok: !!process.env.APP_URL || !!process.env.VERCEL_PROJECT_PRODUCTION_URL, fix: 'On Vercel, set APP_URL to the address of this site. Put the same address in Supabase, Authentication, URL Configuration, as the Site URL.' },
      { name: 'Someone is told about server errors', ok: !!process.env.ERROR_ALERT_URL, fix: 'Optional. On Vercel, set ERROR_ALERT_URL to a Slack, Teams or Discord webhook.' },
    ]);
  }

  if (path[1] === 'tenants' && path[2] && path[3] === 'demo' && method === 'POST') {
    const t = await tenant(path[2]);
    if (!t.is_demo) throw new HttpError(400, 'Mark this company as a demo first');
    if (String(body.confirm || '').trim() !== t.name) throw new HttpError(400, 'Type the company name exactly to confirm');
    const r = must(await db.rpc('seed_demo', { p_schema: t.schema_name, p_days: body.clear ? 0 : 30 })) as any;
    await audit(env, me, body.clear ? 'Demo data cleared' : 'Demo data loaded', t.tenant_id, `${r.sales} sales`);
    return done(r);
  }
  if (path[1] === 'tenants' && path[2] && path[3] === 'backup' && method === 'GET') {
    const t = await tenant(path[2]);
    if (!req.query.table) { await audit(env, me, 'Backup downloaded', t.tenant_id); return done({ format: 1, company: t.name, slug: t.slug, at: new Date().toISOString(), tables: BACKUP.map((x) => x[0]) }); }
    return done(await backupPage(env, t.schema_name, String(req.query.table), Math.max(0, Number(req.query.from) || 0)));
  }
  if (path[1] === 'tenants' && path[2] && path[3] === 'restore' && method === 'POST') {
    const t = await tenant(path[2]);
    if (String(body.confirm || '').trim() !== t.name) throw new HttpError(400, 'Type the company name exactly to confirm');
    if (!body.table) {
      // Only into an empty company, so nothing can be overwritten or mixed
      for (const x of ['sales_transactions', 'plu', 'purchase_orders']) {
        const { count } = await getAdminClient(env, t.schema_name).from(x).select('*', { count: 'exact', head: true });
        if (count) throw new HttpError(400, 'A backup can only be restored into an empty company. Create a new company first.');
      }
      // Clears the starter store and categories so the originals can take their place
      const c = getAdminClient(env, t.schema_name);
      must(await c.from('users').update({ assigned_store_id: null }).not('user_id', 'is', null)); must(await c.from('stores').delete().not('store_id', 'is', null)); must(await c.from('plu_categories').delete().not('category_id', 'is', null));
      await audit(env, me, 'Backup restore started', t.tenant_id, String(body.from || ''));
      return done({ tables: BACKUP.map((x) => x[0]) });
    }
    return done({ saved: await restorePage(env, t.schema_name, String(body.table), body.rows) });
  }
  return false;
}
