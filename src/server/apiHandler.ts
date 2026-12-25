// The whole server API. Vercel (api/*) and the dev server (vite) both run this file.
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import {
  resolveIdentity, isPublicPath, platformRole, defaultSchemaFor, getAdminClient, hashPin, verifyPin, signPosToken,
  isPosLoginThrottled, pinThrottleKey, recordPosAttempt, requestIp, HttpError, type AuthEnv, type Identity,
} from './apiAuth.js';
import { authorizeTenant, assertTenant, routeAllowed, scopeStore, staffByPin, isManager, pinError, MANAGER_PIN_MIN, type Actor } from './access.js';
import { handleUsers } from './users.js';
import { handleTills, activateTill, deviceProfiles, saveDeviceProfile, readDeviceConfig, saveDeviceConfig } from './tills.js';
import { toCsv, toPdf } from './reportOutput.js';
import { dayStart, dayEnd, isDay, localDate, localDateTime } from './dates.js';

function getSupabaseAdmin(schema?: string) {
  return getAdminClient(readEnv(), schema);
}

function readEnv(): AuthEnv {
  return {
    supabaseUrl: process.env.VITE_SUPABASE_URL || '',
    serviceRole: process.env.SERVICE_ROLE || '',
    anonKey: process.env.VITE_SUPABASE_ANON_KEY || '',
  };
}

/** Supabase returns at most 1000 rows per request, so read page by page. */
async function fetchAll(query: any): Promise<{ data: any[] | null; error: any }> {
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query.range(from, from + 999);
    if (error) return { data: null, error };
    out.push(...(data || []));
    if ((data || []).length < 1000) return { data: out, error: null };
  }
}

async function applyDue(env: AuthEnv, schema: string): Promise<number> {
  const { data, error } = await getAdminClient(env, 'public').rpc('apply_due_plu_changes', { p_schema: schema });
  if (error) console.error('Scheduled price changes:', error.message);
  return data ?? 0;
}

/** Company for the public pages, by slug or schema, and only if it is a real active company. */
async function publicSchema(env: AuthEnv, req: any, body: any): Promise<string> {
  const slug = String(req.query.tenant_slug || body.tenant_slug || '');
  const schema = String(req.query.tenant_schema || body.tenant_schema || '');
  if (!slug && !schema) throw new HttpError(400, 'tenant_schema or tenant_slug required');
  if (schema) return (await assertTenant(env, schema)).schema_name;
  const { data } = await getAdminClient(env, 'public').from('tenants').select('schema_name').eq('slug', slug).eq('is_active', true).maybeSingle();
  if (!data) throw new HttpError(404, 'Tenant not found');
  return data.schema_name;
}

function mergeTenantSchema(meta: any, schema: string) {
  const current = Array.isArray(meta?.tenant_schemas)
    ? (meta.tenant_schemas as string[])
    : meta?.tenant_schema
      ? [meta.tenant_schema]
      : [];
  return {
    ...(meta || {}),
    tenant_schemas: [...new Set([...current, schema])],
    tenant_schema: meta?.tenant_schema || schema,
  };
}

function emailConflictResponse(res: any, existing: any) {
  return res.status(409).json({
    error: 'EMAIL_EXISTS',
    message: 'This email is already registered to another user',
    existingUser: {
      id: existing.id,
      email: existing.email,
      full_name: existing.user_metadata?.full_name || '',
      tenant_schema: existing.user_metadata?.tenant_schema || null,
      confirmed_at: existing.confirmed_at || null,
      last_sign_in_at: existing.last_sign_in_at || null,
    },
  });
}

function readPath(req: any): string[] {
  const raw = req.query?.path;
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string') return raw.split('/').filter(Boolean);
  return String(req.url || '').split('?')[0].replace(/^\/api\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
}

export default async function handler(req: any, res: any) {
  const path = readPath(req);
  const route = path.join('/');
  const method = req.method || 'GET';
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const env = readEnv();
  let identity: Identity | null = null;
  let actor: Actor | null = null;
  let schema = '';
  res.setHeader('Cache-Control', 'no-store');

  try {
    if (!isPublicPath(method, route)) {
      identity = await resolveIdentity(req, env);
      if (!identity) return res.status(401).json({ error: 'Unauthorized — missing or invalid session' });

      if (path[0] === 'admin') {
        schema = 'public';
        // A manager choosing a store at a terminal may list stores (and, for the platform team, companies)
        const p = identity.kind === 'pos' ? identity.payload : null;
        const picking = p && method === 'GET' && p.store_id === 'pending' &&
          ((p.role === 'super_admin' && (route === 'admin/tenants' || route === 'admin/stores')) || (p.role !== 'super_admin' && isManager(p.role) && route === 'admin/stores'));
        if (!picking) {
          const role = identity.kind === 'jwt' ? await platformRole(env, identity.user.id) : null;
          if (!role) return res.status(403).json({ error: 'Super admin session required' });
          const supportMay = method === 'GET' || route.startsWith('admin/settings/') || route.endsWith('/main-user/resend-invite');
          if (role === 'support' && !supportMay) return res.status(403).json({ error: 'Only super admins can do this' });
        }
      } else if (route !== 'pos/admin-finalize') {
        schema = String(req.query.tenant_schema || body.tenant_schema || '') || defaultSchemaFor(identity) || '';
        if (!schema) return res.status(400).json({ error: 'tenant_schema is required' });
        actor = await authorizeTenant(env, identity, schema, req.headers['x-staff-id']);
        if (!routeAllowed(actor, method, route)) return res.status(403).json({ error: 'You do not have permission to do this' });
      }
    }
    const supabaseAdmin = getAdminClient(env, schema || undefined);
    // Audit entries carry the real signed-in name, not whatever the browser sends
    const username = actor?.name || (actor?.role === 'super_admin' ? 'Performa BI' : 'system');
    if ('username' in body && path[0] !== 'users') body.username = username;

    if (route === 'tills/activate' && method === 'POST') return res.json(await activateTill(env, req, body));

    // Reports: every report returns rows; CSV and PDF are made from those rows here.
    if (path[0] === 'reports' && (req.query.format === 'csv' || req.query.format === 'pdf')) {
      const format = req.query.format as 'csv' | 'pdf';
      const json = res.json.bind(res);
      const { data: store } = req.query.store_id ? await supabaseAdmin.from('stores').select('name').eq('store_id', req.query.store_id).maybeSingle() : { data: null };
      const company = (await assertTenant(env, schema)).name;
      let sent = false;
      res.json = (p: any) => {
        if (sent || !Array.isArray(p?.data)) return json(p);
        sent = true;
        const name = `${path[1]}.${format}`;
        res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
        if (format === 'csv') { res.setHeader('Content-Type', 'text/csv; charset=utf-8'); return res.send(toCsv(p)); }
        const snapshot = ['stock', 'plu-list', 'users-stores'].includes(path[1]);
        return toPdf(p, {
          title: path[1].replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).replace('Plu', 'PLU').replace('Cogs', 'Cost of Goods Sold'),
          company, store: store?.name || 'All stores',
          period: snapshot ? `As of ${localDate(new Date())}` : `${req.query.date_from || 'Start'} to ${req.query.date_to || 'today'}`,
        }).then((pdf) => { res.setHeader('Content-Type', 'application/pdf'); return res.send(Buffer.from(pdf)); });
      };
    }

    // PLU Categories
    if (path[0] === 'plu_categories') {
      if (method === 'GET') {
        const { data, error } = await supabaseAdmin.from('plu_categories').select('*').order('name');
        if (error) return res.status(400).json({ error: error.message });
        return res.json(data);
      }
      if (path[1] === 'create' && method === 'POST') {
        const { name, created_by } = body;
        const { data, error } = await supabaseAdmin.from('plu_categories').insert({ name, created_by }).select().single();
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true, category: data });
      }
      if (path[1] && method === 'PUT') {
        const { error } = await supabaseAdmin.from('plu_categories').update({ name: body.name }).eq('category_id', path[1]);
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true });
      }
      if (path[1] && method === 'DELETE') {
        const { count } = await supabaseAdmin.from('plu').select('plu_id', { count: 'exact', head: true }).eq('category_id', path[1]);
        if ((count ?? 0) > 0) return res.status(400).json({ error: 'Cannot delete — category is assigned to PLUs.' });
        const { error } = await supabaseAdmin.from('plu_categories').delete().eq('category_id', path[1]);
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true });
      }
    }

    // Item Sizing
    if (path[0] === 'item-sizing') {
      if (method === 'GET') {
        const { data, error } = await supabaseAdmin.from('item_sizing').select('*').order('unit_type').order('packs_per_case');
        if (error) return res.status(400).json({ error: error.message });
        return res.json(data);
      }
      if (path[1] === 'create' && method === 'POST') {
        const { unit_type, units_per_pack, packs_per_case } = body;
        const payload: Record<string, unknown> = { unit_type, packs_per_case };
        if (unit_type === 'each') {
          payload.units_per_pack = Math.floor(Number(units_per_pack));
          payload.packs_per_case = Math.floor(Number(packs_per_case));
        } else {
          payload.units_per_pack = Number(units_per_pack);
          payload.packs_per_case = Number(packs_per_case);
        }
        const { data, error } = await supabaseAdmin.from('item_sizing').insert(payload).select().single();
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true, item: data });
      }
      if (path[1] && method === 'PUT') {
        const { unit_type, units_per_pack, packs_per_case } = body;
        const payload: Record<string, unknown> = { unit_type, packs_per_case };
        if (unit_type === 'each') {
          payload.units_per_pack = Math.floor(Number(units_per_pack));
          payload.packs_per_case = Math.floor(Number(packs_per_case));
        } else {
          payload.units_per_pack = Number(units_per_pack);
          payload.packs_per_case = Number(packs_per_case);
        }
        const { error } = await supabaseAdmin.from('item_sizing').update(payload).eq('id', path[1]);
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true });
      }
      if (path[1] && method === 'DELETE') {
        const { error } = await supabaseAdmin.from('item_sizing').delete().eq('id', path[1]);
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true });
      }
    }

    // PLU Scheduled Changes (applied by the server, see apply_due_plu_changes)
    if (path[0] === 'plu_scheduled_changes') {
      if (method === 'GET') {
        const { data, error } = await supabaseAdmin.from('plu_scheduled_changes').select('*, plu(plu_number, name)').is('applied_at', null).order('scheduled_at');
        if (error) return res.status(400).json({ error: error.message });
        return res.json(data);
      }
      if (path[1] === 'apply' && method === 'POST') return res.json({ applied: await applyDue(env, schema) });
      if (method === 'POST') {
        const { plu_id, payload, scheduled_at } = body;
        const when = new Date(scheduled_at);
        if (Number.isNaN(when.getTime()) || when.getTime() <= Date.now()) return res.status(400).json({ error: 'Choose a date and time in the future' });
        const clean: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(payload || {})) {
          if (!/^(headoffice_price|store_00[1-9])$/.test(k)) return res.status(400).json({ error: 'Only prices can be scheduled' });
          const n = Number(v);
          if (v === null || v === '' || !Number.isFinite(n) || n < 0) return res.status(400).json({ error: 'Enter a valid price' });
          clean[k] = Math.round(n * 100) / 100;
        }
        if (!Object.keys(clean).length) return res.status(400).json({ error: 'Enter a new price' });
        const { data, error } = await supabaseAdmin.from('plu_scheduled_changes').insert({ plu_id, payload: clean, scheduled_at: when.toISOString(), created_by: username }).select().single();
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true, scheduled_change: data });
      }
      if (path[1] && method === 'DELETE') {
        const { error } = await supabaseAdmin.from('plu_scheduled_changes').delete().eq('id', path[1]).is('applied_at', null);
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true });
      }
    }

    // PLU
    if (path[0] === 'plu') {
      if (!path[1] && method === 'GET') {
        await applyDue(env, schema);
        const { data, error } = await fetchAll(supabaseAdmin.from('plu').select('*, plu_categories(name)').order('plu_number').order('plu_id'));
        if (error) return res.status(400).json({ error: error.message });
        return res.json(data);
      }
      if (path[1] === 'create' && method === 'POST') {
        const { name, plu_number, headoffice_price, category_id, ...rest } = body;
        const { count } = await supabaseAdmin.from('plu').select('plu_id', { count: 'exact', head: true }).eq('plu_number', plu_number);
        if ((count ?? 0) > 0) return res.status(400).json({ error: `PLU number "${plu_number}" already exists.` });
        const { data, error } = await supabaseAdmin.from('plu').insert({ name, plu_number, headoffice_price, category_id, ...rest }).select('*, plu_categories(name)').single();
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true, plu: data });
      }
      if (path[1] === 'ean' && path[2] && method === 'GET') {
        const { data, error } = await supabaseAdmin.from('plu').select('*').eq('ean', path[2]).maybeSingle();
        if (error) return res.status(400).json({ error: error.message });
        if (!data) return res.status(404).json({ error: 'Not found' });
        return res.json(data);
      }
      if (path[1] && method === 'PUT') {
        const { data: oldPlu } = await supabaseAdmin.from('plu').select('*').eq('plu_id', path[1]).single();
        const username = body.username || 'system';
        const { username: _u, ...updateData } = body;
        if (updateData.plu_number) {
          const { count } = await supabaseAdmin.from('plu').select('plu_id', { count: 'exact', head: true }).eq('plu_number', updateData.plu_number).neq('plu_id', path[1]);
          if ((count ?? 0) > 0) return res.status(400).json({ error: `PLU number "${updateData.plu_number}" already exists.` });
        }
        const { error } = await supabaseAdmin.from('plu').update(updateData).eq('plu_id', path[1]);
        if (error) return res.status(400).json({ error: error.message });
        if (oldPlu) {
          for (const key of Object.keys(updateData).filter((k) => oldPlu[k] !== updateData[k])) {
            await supabaseAdmin.from('logbook').insert({ entity: 'PLU', entity_label: `${oldPlu.plu_number}, ${oldPlu.name}`, field: key, old_value: oldPlu[key] ?? '', new_value: updateData[key] ?? '', username });
          }
        }
        return res.json({ success: true });
      }
      if (path[1] && method === 'DELETE') {
        const { error } = await supabaseAdmin.from('plu').delete().eq('plu_id', path[1]);
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true });
      }
    }

    // Users (src/server/users.ts)
    if (path[0] === 'users') return await handleUsers(env, req, res, actor!, path, method, body);

    // A user has set their own new password
    if (path.join('/') === 'me/password-changed' && method === 'POST') {
      await supabaseAdmin.from('users').update({ requires_password_change: false }).eq('user_id', actor!.uid);
      return res.json({ success: true });
    }

    // Tills and device catalogue (src/server/tills.ts)
    if (path[0] === 'tills') return await handleTills(env, req, res, actor!, path, method, body);
    if (path[0] === 'device-profiles' && method === 'GET') return res.json(await deviceProfiles(env));

    // Logbook
    if (path[0] === 'logbook') {
      if (method === 'GET') {
        const { data, error } = await supabaseAdmin.from('logbook').select('*').order('timestamp', { ascending: false }).limit(1000);
        if (error) return res.status(400).json({ error: error.message });
        return res.json(data);
      }
      if (path[1] === 'create' && method === 'POST') {
        const { entity, entityLabel, field, oldValue, newValue, username, action } = body;
        const insertData: Record<string, unknown> = { entity, entity_label: entityLabel, field, old_value: oldValue, new_value: newValue, username };
        if (action) insertData.action = action;
        const { error } = await supabaseAdmin.from('logbook').insert(insertData);
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true });
      }
    }

    // Suppliers
    if (path[0] === 'suppliers') {
      if (method === 'GET') {
        const { data, error } = await supabaseAdmin.from('suppliers').select('*').order('name');
        if (error) return res.status(400).json({ error: error.message });
        return res.json(data);
      }
      if (path[1] === 'create' && method === 'POST') {
        const { username: _supplierUsername, name, contact_email, phone, address, payment_terms, vat_number, company_reg_number, bank_details } = body;
        const { data, error } = await supabaseAdmin.from('suppliers').insert({ name, contact_email, phone, address, payment_terms, vat_number, company_reg_number, bank_details }).select().single();
        if (error) return res.status(400).json({ error: error.message });
        const username = body.username || 'system';
        await supabaseAdmin.from('logbook').insert({ entity: 'Supplier', entity_label: name, field: '[CREATED]', old_value: '', new_value: `Supplier created with email: ${contact_email}`, username });
        return res.json({ success: true, supplier: data });
      }
      if (path[1] && method === 'PUT') {
        const { data: oldSupplier } = await supabaseAdmin.from('suppliers').select('*').eq('supplier_id', path[1]).single();
        const { username: _supplierUsername, ...updates } = body;
        const username = body.username || 'system';
        const { data, error } = await supabaseAdmin.from('suppliers').update(updates).eq('supplier_id', path[1]).select().single();
        if (error) return res.status(400).json({ error: error.message });
        if (oldSupplier) {
          for (const key of Object.keys(updates)) {
            if (JSON.stringify(oldSupplier[key]) !== JSON.stringify(updates[key])) {
              await supabaseAdmin.from('logbook').insert({ entity: 'Supplier', entity_label: oldSupplier.name, field: key, old_value: String(oldSupplier[key] || ''), new_value: String(updates[key] || ''), username });
            }
          }
        }
        return res.json({ success: true, supplier: data });
      }
    }

    // Purchase Orders
    if (path[0] === 'purchase-orders') {
      if (method === 'GET' && !path[1]) {
        const { data, error } = await supabaseAdmin.from('purchase_orders').select('*, suppliers(name), stores(name), purchase_order_items(*, plu(name, plu_number))').order('created_at', { ascending: false });
        if (error) return res.status(400).json({ error: error.message });
        return res.json(data);
      }
      if (path[1] === 'save-draft' && method === 'POST') {
        const { supplier_id, store_id, items, created_by, expected_delivery_date } = body;
        if (expected_delivery_date != null && expected_delivery_date !== '') {
          const parsed = new Date(`${expected_delivery_date}T00:00:00Z`);
          if (Number.isNaN(parsed.getTime())) return res.status(400).json({ error: 'expected_delivery_date must be a valid date (YYYY-MM-DD)' });
        }
        let { data: po } = await supabaseAdmin.from('purchase_orders').select('*').eq('supplier_id', supplier_id).eq('store_id', store_id).eq('status', 'draft').maybeSingle();
        if (!po) {
          const now = new Date();
          const year = now.getFullYear();
          const ts = String(Date.now()).slice(-6);
          const po_number = `PO-${year}-${ts}`;
          const { data: newPo, error: createError } = await supabaseAdmin.from('purchase_orders').insert({ po_number, supplier_id, store_id, status: 'draft', created_by, ...(expected_delivery_date ? { expected_delivery_date } : {}) }).select().single();
          if (createError) return res.status(400).json({ error: createError.message });
          po = newPo;
          const { data: supplierName } = await supabaseAdmin.from('suppliers').select('name').eq('supplier_id', supplier_id).single();
          await supabaseAdmin.from('logbook').insert({ entity: 'Purchase Order', entity_label: po_number, field: 'status', old_value: '', new_value: `Draft Created (Supplier: ${supplierName?.name || 'Unknown'})`, username: 'system' });
        }
        for (const item of items) {
          const cost = Number(item.cost_price_at_order || 0);
          const { data: existingItem } = await supabaseAdmin.from('purchase_order_items').select('*').eq('po_id', po.po_id).eq('plu_id', item.plu_id).maybeSingle();
          if (existingItem) {
            const upd = await supabaseAdmin.from('purchase_order_items').update({ quantity_ordered: Number(existingItem.quantity_ordered) + Number(item.quantity_ordered) }).eq('po_item_id', existingItem.po_item_id);
            if (upd.error) return res.status(400).json({ error: upd.error.message });
          } else {
            const ins = await supabaseAdmin.from('purchase_order_items').insert({ po_id: po.po_id, plu_id: item.plu_id, quantity_ordered: Number(item.quantity_ordered), cost_price_at_order: cost });
            if (ins.error) return res.status(400).json({ error: ins.error.message });
          }
        }
        // The order may already have had lines, so total everything on it
        const { data: allLines } = await supabaseAdmin.from('purchase_order_items').select('quantity_ordered, cost_price_at_order').eq('po_id', po.po_id);
        const totalCost = Math.round((allLines || []).reduce((t: number, l: any) => t + Number(l.quantity_ordered) * Number(l.cost_price_at_order), 0) * 100) / 100;
        const { data: finalPo } = await supabaseAdmin.from('purchase_orders').update({ total_cost: totalCost }).eq('po_id', po.po_id).select('*, suppliers(name), stores(name), purchase_order_items(*, plu(name, plu_number))').single();
        return res.json({ success: true, purchase_order: finalPo });
      }
      if (path[1] && path[2] === 'lock' && method === 'PUT') {
        const { data: poDetails } = await supabaseAdmin.from('purchase_orders').select('po_number').eq('po_id', path[1]).single();
        const { error } = await supabaseAdmin.from('purchase_orders').update({ status: 'ordered', downloaded_at: new Date().toISOString() }).eq('po_id', path[1]);
        if (error) return res.status(400).json({ error: error.message });
        if (poDetails) {
          await supabaseAdmin.from('logbook').insert({ entity: 'Purchase Order', entity_label: poDetails.po_number, field: 'status', old_value: 'draft', new_value: 'ordered (Locked & PDF Downloaded)', username: 'system' });
        }
        return res.json({ success: true });
      }
    }

    // Supplier Products
    if (path[0] === 'supplier-products') {
      // GET: list with PLU details
      if (method === 'GET') {
        const supplier_id = typeof req.query.supplier_id === 'string' ? req.query.supplier_id : null;
        let query = supabaseAdmin.from('supplier_products').select('*, plu(plu_id, plu_number, name)');
        if (supplier_id) query = query.eq('supplier_id', supplier_id);
        const { data, error } = await query;
        if (error) return res.status(400).json({ error: error.message });
        return res.json(data);
      }
      // DELETE: remove link
      if (path[1] && method === 'DELETE') {
        const { error } = await supabaseAdmin.from('supplier_products').delete().eq('supplier_product_id', path[1]);
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true });
      }
      // POST: link/upsert
      if (path[1] === 'link' && method === 'POST') {
        const { supplier_id, plu_id, supplier_sku, cost_price, is_preferred, lead_time_days } = body;
        const { data, error } = await supabaseAdmin.from('supplier_products').upsert({ supplier_id, plu_id, supplier_sku, cost_price, is_preferred, lead_time_days }, { onConflict: 'supplier_id,plu_id' }).select().single();
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true, supplier_product: data });
      }
    }

    // Purchase Orders: auto-suggest
    if (path[0] === 'purchase-orders' && path[1] === 'suggestions' && method === 'POST') {
      const { store_id } = body;
      if (!store_id) return res.status(400).json({ error: 'store_id is required' });

      const now = new Date();
      const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const eightWeeksAgo = new Date(now.getTime() - 56 * 24 * 60 * 60 * 1000).toISOString();

      const { data: store } = await supabaseAdmin.from('stores').select('name').eq('store_id', store_id).single();
      const storeName = store?.name || 'Unknown';

      const { data: supplierProducts, error: spError } = await supabaseAdmin
        .from('supplier_products')
        .select('*, plu(plu_id, plu_number, name), suppliers!inner(supplier_id, name)')
        .eq('is_preferred', true);

      if (spError) return res.status(400).json({ error: spError.message });

      if (!supplierProducts || supplierProducts.length === 0) {
        return res.json({ suggestions: [] });
      }

      const { data: salesData } = await supabaseAdmin
        .from('sale_items')
        .select('plu_id, quantity, sales_transactions!inner(store_id, created_at)')
        .gte('sales_transactions.created_at', sevenDaysAgo)
        .eq('sales_transactions.store_id', store_id)
        .neq('sales_transactions.status', 'void');

      const salesMap = new Map<string, number>();
      if (salesData) {
        for (const si of salesData) {
          const curr = salesMap.get(si.plu_id) ?? 0;
          salesMap.set(si.plu_id, curr + Number(si.quantity));
        }
      }

      // Business-date based (D6): prefer delivered_date, fall back to the
      // received_at audit stamp for legacy rows.
      const { data: receiptDataRaw } = await supabaseAdmin
        .from('purchase_order_items')
        .select('plu_id, quantity_received, purchase_orders!inner(store_id, delivered_date, received_at, status)')
        .in('purchase_orders.status', ['received', 'partially_received'])
        .eq('purchase_orders.store_id', store_id);
      const eightWeeksAgoMs = new Date(eightWeeksAgo).getTime();
      const receiptData = (receiptDataRaw || []).filter((ri: any) => {
        const po = (ri as any).purchase_orders;
        if (!po) return false;
        if (po.delivered_date) return new Date(`${po.delivered_date}T00:00:00Z`).getTime() >= eightWeeksAgoMs;
        return po.received_at ? new Date(po.received_at).getTime() >= eightWeeksAgoMs : false;
      });

      const receiptMap = new Map<string, { total: number; count: number }>();
      if (receiptData) {
        for (const ri of receiptData) {
          const qty = Number(ri.quantity_received);
          if (qty <= 0) continue;
          const curr = receiptMap.get(ri.plu_id) ?? { total: 0, count: 0 };
          curr.total += qty;
          curr.count += 1;
          receiptMap.set(ri.plu_id, curr);
        }
      }

      const supplierGroups = new Map<string, { supplier_id: string; supplier_name: string; items: any[]; total_cost: number }>();

      for (const sp of supplierProducts) {
        const plu = (sp as any).plu;
        const supplier = (sp as any).suppliers;
        if (!plu || !supplier) continue;

        const totalSales7d = salesMap.get(sp.plu_id) ?? 0;
        const avgDailySales = totalSales7d / 7;
        const receiptAgg = receiptMap.get(sp.plu_id);
        const avgReceipt8wk = receiptAgg ? receiptAgg.total / receiptAgg.count : 0;

        let suggestedQty = 0;
        if (avgDailySales > 0) {
          suggestedQty = Math.max(avgReceipt8wk, Math.ceil(avgDailySales * sp.lead_time_days));
        } else {
          suggestedQty = Math.ceil(avgReceipt8wk);
        }

        if (suggestedQty <= 0) continue;

        const group = supplierGroups.get(supplier.supplier_id) ?? {
          supplier_id: supplier.supplier_id,
          supplier_name: supplier.name,
          items: [] as any[],
          total_cost: 0,
        };

        const cost = Number(sp.cost_price) * suggestedQty;
        group.items.push({
          plu_id: sp.plu_id,
          plu_number: plu.plu_number,
          plu_name: plu.name,
          avg_receipt_8wk: Math.round(avgReceipt8wk * 100) / 100,
          avg_daily_sales: Math.round(avgDailySales * 100) / 100,
          lead_time_days: sp.lead_time_days,
          supplier_sku: sp.supplier_sku ?? undefined,
          suggested_qty: suggestedQty,
        });
        group.total_cost += cost;
        supplierGroups.set(supplier.supplier_id, group);
      }

      const suggestions = Array.from(supplierGroups.values()).map((g) => ({
        supplier_id: g.supplier_id,
        supplier_name: g.supplier_name,
        store_id,
        store_name: storeName,
        items: g.items,
        total_suggested_cost: Math.round(g.total_cost * 100) / 100,
      }));

      return res.json({ suggestions });
    }

    // Stores: public list for loyalty sign-up (no VAT numbers or internal fields)
    if (path[0] === 'stores' && method === 'GET') {
      const { data, error } = await getAdminClient(env, await publicSchema(env, req, body)).from('stores')
        .select('store_id, name, address, postcode, store_number').eq('is_active', true).order('name');
      if (error) return res.status(500).json({ error: error.message });
      return res.json(data);
    }

    // POS: check a PIN inside a known company (opening a basket, clock, goods in)
    if (path[0] === 'pos' && path[1] === 'login' && method === 'POST') {
      const wanted = String(req.query.tenant_schema || body.tenant_schema || '');
      if (!wanted) return res.status(400).json({ error: 'tenant_schema is required' });
      await assertTenant(env, wanted);
      const u = await staffByPin(env, req, wanted, body.pin);
      const { data: store } = u.assigned_store_id
        ? await getAdminClient(env, wanted).from('stores').select('name').eq('store_id', u.assigned_store_id).maybeSingle()
        : { data: null };
      const user = { user_id: u.user_id, full_name: u.full_name, role: u.role, assigned_store_id: u.assigned_store_id, assigned_store_name: store?.name || null };
      if (body.verify_only) return res.json({ user });
      return res.json({ user, pos_token: signPosToken(env, { uid: u.user_id, schema: wanted, store_id: u.assigned_store_id || undefined, role: u.role }), expires_in: 43200 });
    }

    // POS: PIN entry in a browser. Staff open their own store, managers choose one.
    if (path[0] === 'pos' && path[1] === 'pin-login' && method === 'POST') {
      const pin = String(body.pin || '');
      if (!/^\d{4,8}$/.test(pin)) return res.status(400).json({ error: 'PIN must be 4-8 digits' });
      const ip = requestIp(req);
      const key = pinThrottleKey(undefined, ip);
      if ((await isPosLoginThrottled(env, key)) || (await isPosLoginThrottled(env, 'pin:everywhere', 300))) {
        return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
      }
      const pub = getAdminClient(env, 'public');
      const failed = async (status: number, error: string, extra = {}) => {
        await recordPosAttempt(env, key, false, ip);
        await recordPosAttempt(env, 'pin:everywhere', false, ip);
        return res.status(status).json({ error, ...extra });
      };

      // Platform team: only with a PIN long enough to resist guessing
      if (pin.length >= MANAGER_PIN_MIN) {
        const { data: team } = await pub.from('super_users').select('super_user_id, full_name, pin_hash').eq('is_active', true).eq('role', 'super_admin');
        const su = (team || []).find((u: any) => verifyPin(pin, u.pin_hash).ok);
        if (su) {
          await recordPosAttempt(env, key, true, ip);
          return res.json({
            kind: 'admin',
            pending_token: signPosToken(env, { uid: su.super_user_id, schema: 'public', store_id: 'pending', role: 'super_admin' }),
            user: { user_id: su.super_user_id, full_name: su.full_name, role: 'super_admin' },
          });
        }
      }

      // PINs are only unique inside a company, so two companies can share one.
      // Never guess which was meant.
      const slug = String(body.tenant_slug || '').trim().toLowerCase();
      let q = pub.from('tenants').select('schema_name, slug, name').eq('is_active', true);
      if (slug) q = q.eq('slug', slug);
      const { data: tenants } = await q;
      const matches: any[] = [];
      for (const t of tenants || []) {
        const { data: users } = await getAdminClient(env, t.schema_name).from('users')
          .select('user_id, username, full_name, role, pin_hash, assigned_store_id, stores!assigned_store_id(name, store_number)').eq('is_active', true);
        const u = (users || []).find((x: any) => verifyPin(pin, x.pin_hash).ok);
        if (u) matches.push({ t, u });
      }
      if (matches.length === 0) return await failed(401, 'Invalid PIN');
      if (matches.length > 1) return await failed(409, 'Enter your company code as well as your PIN', { need_company: true });
      const { t, u } = matches[0];
      const { data: login } = await pub.auth.admin.getUserById(u.user_id);
      if (login?.user && !(login.user as any).confirmed_at) return await failed(401, 'Please verify your email before using the terminal');
      await recordPosAttempt(env, key, true, ip);

      if (isManager(u.role)) {
        return res.json({
          kind: 'admin', tenant_schema: t.schema_name, tenant_slug: t.slug, tenant_name: t.name,
          pending_token: signPosToken(env, { uid: u.user_id, schema: t.schema_name, store_id: 'pending', role: u.role }),
          user: { user_id: u.user_id, full_name: u.full_name, role: u.role },
        });
      }
      if (!u.assigned_store_id) return res.status(403).json({ error: 'You have no assigned store — ask an admin to assign one.' });
      return res.json({
        kind: 'user', tenant_slug: t.slug, tenant_schema: t.schema_name, store_number: u.stores?.store_number || null,
        user: { user_id: u.user_id, username: u.username, full_name: u.full_name, role: u.role, assigned_store_id: u.assigned_store_id, assigned_store_name: u.stores?.name || null },
        pos_token: signPosToken(env, { uid: u.user_id, schema: t.schema_name, store_id: u.assigned_store_id, role: u.role }),
        expires_in: 43200,
      });
    }

    // POS: a manager picks the store (pending token -> full token)
    if (path[0] === 'pos' && path[1] === 'admin-finalize' && method === 'POST') {
      const { tenant_schema, store_id } = body;
      if (!tenant_schema || !store_id) return res.status(400).json({ error: 'tenant_schema and store_id required' });
      if (!identity || identity.kind !== 'pos' || identity.payload.store_id !== 'pending' || !isManager(identity.payload.role)) {
        return res.status(403).json({ error: 'Verify your PIN first' });
      }
      if (identity.payload.role !== 'super_admin' && identity.payload.schema !== tenant_schema) return res.status(403).json({ error: 'Not a member of this tenant' });
      await assertTenant(env, tenant_schema);
      const { data: store } = await getAdminClient(env, tenant_schema).from('stores').select('store_id, name').eq('store_id', store_id).maybeSingle();
      if (!store) return res.status(400).json({ error: 'Store not found in this tenant' });
      return res.json({
        user: { user_id: identity.payload.uid, full_name: null, role: identity.payload.role, assigned_store_id: store.store_id, assigned_store_name: store.name },
        pos_token: signPosToken(env, { uid: identity.payload.uid, schema: tenant_schema, store_id: store.store_id, role: identity.payload.role }),
        expires_in: 43200,
      });
    }

    // POS: clock in, clock out, status. A PIN proves who; without one you are yourself.
    if (path[0] === 'pos' && ['clock-in', 'clock-out', 'clock-status'].includes(path[1])) {
      const pin = body.pin || req.headers['x-staff-pin'];
      const who = pin ? (await staffByPin(env, req, schema, pin, actor!.deviceId || undefined)).user_id : actor!.uid;
      const asked = body.user_id || req.query.user_id;
      if (!who) return res.status(400).json({ error: 'Enter your PIN' });
      if (!pin && asked && asked !== who) return res.status(403).json({ error: 'Enter that person\'s PIN' });
      const openShift = () => supabaseAdmin.from('staff_timesheets').select('*').eq('user_id', who).is('clock_out', null).order('clock_in', { ascending: false }).limit(1).maybeSingle();
      if (path[1] === 'clock-status' && method === 'GET') {
        const { data, error } = await supabaseAdmin.from('staff_timesheets').select('*').eq('user_id', who).order('clock_in', { ascending: false }).limit(5);
        if (error) return res.status(400).json({ error: error.message });
        return res.json(data);
      }
      if (path[1] === 'clock-in' && method === 'POST') {
        const storeId = scopeStore(actor!, body.store_id);
        const { data: store } = await supabaseAdmin.from('stores').select('store_id').eq('store_id', storeId).maybeSingle();
        if (!store) return res.status(400).json({ error: 'Store not found in this tenant' });
        if ((await openShift()).data) return res.status(400).json({ error: 'Already clocked in' });
        const { data, error } = await supabaseAdmin.from('staff_timesheets').insert({ store_id: storeId, user_id: who, clock_in: new Date().toISOString() }).select().single();
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true, timesheet: data });
      }
      if (path[1] === 'clock-out' && method === 'PUT') {
        const { data: open } = await openShift();
        if (!open) return res.status(400).json({ error: 'No open clock-in found' });
        const { data, error } = await supabaseAdmin.from('staff_timesheets').update({ clock_out: new Date().toISOString() }).eq('timesheet_id', open.timesheet_id).select().single();
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true, timesheet: data });
      }
    }

    // Checklists
    if (path[0] === 'checklists') {
      // GET: list templates
      if (method === 'GET' && !path[1]) {
        const store_id = scopeStore(actor!, req.query.store_id);
        if (!store_id) return res.status(400).json({ error: 'store_id required' });
        let query = supabaseAdmin.from('store_checklists').select('*').eq('store_id', store_id).order('sort_order', { ascending: true });
        const type = typeof req.query.type === 'string' ? req.query.type : null;
        if (type) query = query.eq('type', type);
        const { data, error } = await query;
        if (error) return res.status(400).json({ error: error.message });
        return res.json(data);
      }
      // POST: create task
      if (path[1] === 'create' && method === 'POST') {
        const { store_id, type, task_name, sort_order } = body;
        if (!store_id || !type || !task_name) return res.status(400).json({ error: 'store_id, type, and task_name required' });
        const { data, error } = await supabaseAdmin.from('store_checklists').insert({ store_id, type, task_name, sort_order: sort_order ?? 0 }).select().single();
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true, checklist: data });
      }
      // PUT: update task
      if (path[1] && method === 'PUT') {
        const { task_name, sort_order, type } = body;
        const updates: Record<string, unknown> = {};
        if (task_name !== undefined) updates.task_name = task_name;
        if (sort_order !== undefined) updates.sort_order = sort_order;
        if (type !== undefined) updates.type = type;
        const { error } = await supabaseAdmin.from('store_checklists').update(updates).eq('checklist_id', path[1]);
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true });
      }
      // DELETE: delete task
      if (path[1] && method === 'DELETE') {
        const { error } = await supabaseAdmin.from('store_checklists').delete().eq('checklist_id', path[1]);
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true });
      }
    }

    // Purchase Orders: pending (for Goods In)
    if (path[0] === 'purchase-orders' && path[1] === 'pending' && method === 'GET') {
      const store_id = scopeStore(actor!, req.query.store_id);
      if (!store_id) return res.status(400).json({ error: 'store_id required' });
      const { data, error } = await supabaseAdmin.from('purchase_orders').select('*, suppliers(name), purchase_order_items(*, plu(name, plu_number))').eq('store_id', store_id).in('status', ['ordered', 'partially_received']).order('created_at', { ascending: false });
      if (error) return res.status(400).json({ error: error.message });
      return res.json(data);
    }

    // Purchase Orders: receive delivery (Goods In)
    if (path[0] === 'purchase-orders' && path[1] === 'receive' && method === 'POST') {
      const { po_id, items, pin, delivered_date } = body;
      if (!po_id || !items?.length) return res.status(400).json({ error: 'po_id and items required' });
      if (delivered_date != null && delivered_date !== '') {
        const parsed = new Date(`${delivered_date}T00:00:00Z`);
        if (Number.isNaN(parsed.getTime())) return res.status(400).json({ error: 'delivered_date must be a valid date (YYYY-MM-DD)' });
        if (parsed.getTime() > Date.now()) return res.status(400).json({ error: 'delivered_date cannot be in the future' });
      }
      let receiver: { user_id: string; full_name: string } | null = null;
      if (pin) receiver = await staffByPin(env, req, schema, pin, actor!.deviceId || undefined);
      else if (actor!.via === 'device') return res.status(400).json({ error: 'Enter your PIN' });
      const { data: po } = await supabaseAdmin.from('purchase_orders').select('store_id, po_number, status').eq('po_id', po_id).maybeSingle();
      if (!po) return res.status(404).json({ error: 'PO not found' });
      scopeStore(actor!, po.store_id);
      if (!['ordered', 'partially_received'].includes(po.status)) return res.status(400).json({ error: 'This order is not waiting for a delivery' });
      // Validate all receive lines first — no partial state on failure
      const receiveLines: { plu_id: string; qty: number; poiItem: any }[] = [];
      for (const item of items) {
        const { plu_id, qty_received } = item;
        if (!plu_id || qty_received == null || Number(qty_received) <= 0) continue;
        const { data: poiItem } = await supabaseAdmin.from('purchase_order_items').select('*').eq('po_id', po_id).eq('plu_id', plu_id).single();
        if (!poiItem) continue;
        const remaining = Number(poiItem.quantity_ordered || 0) - Number(poiItem.quantity_received || 0);
        if (Number(qty_received) > remaining + 1e-9) {
          return res.status(400).json({ error: `Cannot receive more than ordered (${remaining} remaining for this line)` });
        }
        receiveLines.push({ plu_id, qty: Number(qty_received), poiItem });
      }
      let anythingReceived = false;
      for (const line of receiveLines) {
        const newQty = Math.round(((line.poiItem.quantity_received || 0) + line.qty) * 1000) / 1000;
        const { error: qtyErr } = await supabaseAdmin.from('purchase_order_items').update({ quantity_received: newQty }).eq('po_item_id', line.poiItem.po_item_id);
        if (qtyErr) return res.status(500).json({ error: 'Failed to update received quantity: ' + qtyErr.message });
        anythingReceived = true;
        // Check inventory — canonical plu_id key, legacy name-keyed fallback
        let invItem: any = null;
        const byPlu = await supabaseAdmin.from('inventory').select('product_id, stock_quantity').eq('store_id', po.store_id).eq('plu_id', line.plu_id).maybeSingle();
        if (byPlu.data) {
          invItem = byPlu.data;
        } else {
          const legacy = await supabaseAdmin.from('inventory').select('product_id, stock_quantity').eq('store_id', po.store_id).eq('name', line.plu_id).maybeSingle();
          invItem = legacy?.data ?? null;
        }
        if (invItem) {
          const { error: incErr } = await supabaseAdmin.from('inventory').update({ stock_quantity: (invItem.stock_quantity || 0) + line.qty }).eq('product_id', invItem.product_id);
          if (incErr) return res.status(500).json({ error: 'Failed to update stock: ' + incErr.message });
        } else {
          const { data: pluRow } = await supabaseAdmin.from('plu').select('name').eq('plu_id', line.plu_id).single();
          const legacyName = pluRow?.name ? await supabaseAdmin.from('inventory').select('product_id, stock_quantity').eq('store_id', po.store_id).eq('name', pluRow.name).maybeSingle() : null;
          if (legacyName?.data) {
            const { error: incErr } = await supabaseAdmin.from('inventory').update({ stock_quantity: (legacyName.data.stock_quantity || 0) + line.qty }).eq('product_id', legacyName.data.product_id);
            if (incErr) return res.status(500).json({ error: 'Failed to update stock: ' + incErr.message });
          } else {
            const { error: insErr } = await supabaseAdmin.from('inventory').insert({ store_id: po.store_id, plu_id: line.plu_id, name: pluRow?.name || line.plu_id, stock_quantity: line.qty, price: line.poiItem.cost_price_at_order });
            if (insErr) return res.status(500).json({ error: 'Failed to create stock row: ' + insErr.message });
          }
        }
      }
      const { data: allItems } = await supabaseAdmin.from('purchase_order_items').select('quantity_ordered, quantity_received').eq('po_id', po_id);
      const allFullyReceived = allItems?.every((i) => i.quantity_received >= i.quantity_ordered);
      const anyReceived = allItems?.some((i) => i.quantity_received > 0);
      let newStatus = 'ordered';
      if (allFullyReceived) newStatus = 'received';
      else if (anyReceived) newStatus = 'partially_received';
      if (!anythingReceived) return res.json({ success: true, status: newStatus, ...(receiver ? { received_by: receiver.user_id } : {}) });
      // Audit vs business date split (D6): received_at stamped only on first
      // receipt (never re-stamped, never user-overridable); delivered_date is
      // the user-editable business date, defaulting to the receive date.
      const { data: poForStamp } = await supabaseAdmin.from('purchase_orders').select('received_at, delivered_date').eq('po_id', po_id).single();
      const firstReceive = !poForStamp?.received_at;
      const nowIso = new Date().toISOString();
      const effectiveDeliveredDate = (delivered_date != null && delivered_date !== '')
        ? delivered_date
        : (poForStamp?.delivered_date ?? nowIso.slice(0, 10));
      const poUpdate: Record<string, unknown> = { status: newStatus, delivered_date: effectiveDeliveredDate };
      if (firstReceive) poUpdate.received_at = nowIso;
      if (receiver) poUpdate.received_by = receiver.user_id;
      try {
        await supabaseAdmin.from('purchase_orders').update(poUpdate).eq('po_id', po_id);
      } catch {
        if (receiver) {
          delete poUpdate.received_by;
          await supabaseAdmin.from('purchase_orders').update(poUpdate).eq('po_id', po_id);
        } else {
          throw new Error('Failed to update purchase order');
        }
      }
      if (receiver) {
        try {
          await supabaseAdmin.from('logbook').insert({
            entity: 'Purchase Order',
            entity_label: po.po_number || po_id.slice(0, 8),
            field: 'received_by',
            old_value: '',
            new_value: receiver.full_name,
            username: receiver.full_name,
            action: 'receive',
          });
        } catch { /* logbook write is non-fatal */ }
      }
return res.json({ success: true, status: newStatus, delivered_date: effectiveDeliveredDate, ...(receiver ? { received_by: receiver.user_id } : {}) });
    }

    // Settings: get currency
    if (path[0] === 'settings' && path[1] === 'currency' && method === 'GET') {
      const { data } = await supabaseAdmin.from('system_settings').select('value').eq('key', 'currency').single();
      return res.json(data?.value || { symbol: '£', code: 'GBP', notes: [50, 20, 10, 5], coins: [2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01] });
    }

    // Settings: update currency
    if (path[0] === 'settings' && path[1] === 'currency' && method === 'PUT') {
      const { error } = await supabaseAdmin.from('system_settings').upsert({ key: 'currency', value: { symbol: body.symbol, code: body.code, notes: body.notes, coins: body.coins }, updated_at: new Date().toISOString() }, { onConflict: 'key' });
      if (error) return res.status(400).json({ error: error.message });
      return res.json({ success: true });
    }

    // Settings: devices per store, chosen from the catalogue
    if (path[0] === 'settings' && path[1] === 'devices') {
      const storeId = scopeStore(actor!, method === 'GET' ? req.query.store_id : body.store_id);
      if (!storeId) return res.status(400).json({ error: 'store_id required' });
      if (method === 'GET') return res.json(await readDeviceConfig(env, schema, storeId));
      if (method === 'PUT') {
        await saveDeviceConfig(env, schema, storeId, body.config);
        return res.json({ success: true });
      }
    }

    // Settings: what goes at the top of a receipt
    if (path[0] === 'settings' && path[1] === 'receipt' && method === 'GET') {
      const { data } = await supabaseAdmin.from('stores').select('name, address, postcode, vat_number').eq('store_id', scopeStore(actor!, req.query.store_id)).maybeSingle();
      return res.json(data || {});
    }

    // Loyalty Cards: list
    if (path[0] === 'loyalty-cards' && method === 'GET' && !path[1]) {
      const { data, error } = await supabaseAdmin.from('loyalty_cards').select('*').order('customer_name');
      if (error) return res.status(400).json({ error: error.message });
      return res.json(data);
    }

    // Loyalty Cards: create (public registration — rate-limited, no balance injection)
    if (path[0] === 'loyalty-cards' && path[1] === 'create' && method === 'POST') {
      const { customer_name, phone, email } = body;
      if (!customer_name) return res.status(400).json({ error: 'customer_name required' });
      const ipKey = `loyalty-create:${requestIp(req) || 'unknown'}`;
      if (await isPosLoginThrottled(env, ipKey, 10, false)) return res.status(429).json({ error: 'Too many requests. Try again later.' });
      await recordPosAttempt(env, ipKey, true, requestIp(req));
      const client = getAdminClient(env, await publicSchema(env, req, body));
      const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      // Random, not sequential: card numbers must not be guessable
      const card_number = `LC-${today}-${String(crypto.randomInt(0, 100_000_000)).padStart(8, '0')}`;
      const { data, error } = await client.from('loyalty_cards').insert({
        store_id: body.store_id || null, card_number, customer_name: customer_name.trim(),
        phone: phone || null, email: email || null, postcode: body.postcode || null,
        cashback_balance: 0,
      }).select().single();
      if (error) return res.status(400).json({ error: error.message });
      return res.json({ success: true, card: { card_number: data.card_number, customer_name: data.customer_name, cashback_balance: 0 } });
    }

    // Loyalty Cards: update
    if (path[0] === 'loyalty-cards' && path[1] && method === 'PUT') {
      const allowed = ['customer_name', 'phone', 'email', 'postcode', 'store_id', 'cashback_balance', 'is_active'];
      const updates: any = {};
      for (const key of allowed) {
        if (body[key] !== undefined) updates[key] = body[key];
      }
      if (!Object.keys(updates).length) return res.status(400).json({ error: 'No valid fields to update' });
      const { data: existing } = await supabaseAdmin.from('loyalty_cards').select('card_id').eq('card_id', path[1]).maybeSingle();
      if (!existing) return res.status(404).json({ error: 'Card not found' });
      const { error } = await supabaseAdmin.from('loyalty_cards').update(updates).eq('card_id', path[1]);
      if (error) return res.status(400).json({ error: error.message });
      return res.json({ success: true });
    }

    // Loyalty Cards: lookup by number
    if (path[0] === 'loyalty-cards' && path[1] === 'lookup' && path[2] && method === 'GET') {
      const cleaned = path[2].replace(/^loyalty:/, '');
      const { data, error } = await supabaseAdmin.from('loyalty_cards').select('card_id, card_number, customer_name, cashback_balance').eq('card_number', cleaned).eq('is_active', true).single();
      if (error) return res.status(404).json({ error: 'Card not found' });
      return res.json(data);
    }

    // Sales: create. All checks and writes happen in one database transaction (record_sale).
    if (path[0] === 'sales' && path[1] === 'create' && method === 'POST') {
      const storeId = scopeStore(actor!, body.store_id);
      if (!storeId || !Array.isArray(body.items) || !body.items.length) return res.status(400).json({ error: 'store_id and items required' });
      let staffId = body.staff_user_id || actor!.uid;
      if (body.pin) {
        const s = await staffByPin(env, req, schema, body.pin, actor!.deviceId || undefined);
        if (!isManager(s.role) && s.assigned_store_id !== storeId) return res.status(403).json({ error: 'Staff member is not assigned to this store' });
        staffId = s.user_id;
      } else if (!isManager(actor!.role) && staffId !== actor!.uid) {
        return res.status(403).json({ error: 'Sale must be recorded against the signed-in staff member' });
      }
      if (actor!.role === 'super_admin' && staffId === actor!.uid) staffId = null; // platform team are not staff of this company
      await applyDue(env, schema);
      const { data, error } = await getAdminClient(env, 'public').rpc('record_sale', {
        p_schema: schema,
        p: { ...body, pin: undefined, client_sale_id: body.client_sale_id || crypto.randomUUID(), strict: true, sold_at: null,
          store_id: storeId, staff_user_id: staffId, device_id: actor!.deviceId },
      });
      if (error) return res.status(400).json({ error: error.message });
      return res.json({ success: true, duplicate: data.duplicate, transaction: data.transaction });
    }

    // Sales: list
    if (path[0] === 'sales' && method === 'GET') {
      let query = supabaseAdmin.from('sales_transactions').select('*, sale_items(*)').order('created_at', { ascending: false }).order('transaction_id');
      const storeId = scopeStore(actor!, req.query.store_id);
      if (storeId) query = query.eq('store_id', storeId);
      const from = req.query.date || req.query.start_date; const to = req.query.date || req.query.end_date;
      if (isDay(from)) query = query.gte('created_at', dayStart(from));
      if (isDay(to)) query = query.lte('created_at', dayEnd(to));
      if (req.query.payment_method) query = query.eq('payment_method', req.query.payment_method);
      const { data, error } = await fetchAll(query);
      if (error) return res.status(400).json({ error: error.message });
      return res.json(data);
    }

    // Sales: void. A manager, or staff with a manager's PIN.
    if (path[0] === 'sales' && path[1] === 'void' && method === 'POST') {
      if (!body.transaction_id) return res.status(400).json({ error: 'transaction_id required' });
      let by = { id: actor!.uid, name: actor!.name };
      if (!isManager(actor!.role)) {
        if (!body.pin) return res.status(403).json({ error: 'A manager PIN is needed to void a sale', need_manager_pin: true });
        const m = await staffByPin(env, req, schema, body.pin, actor!.deviceId || undefined);
        if (!isManager(m.role)) return res.status(403).json({ error: 'That PIN does not belong to a manager', need_manager_pin: true });
        by = { id: m.user_id, name: m.full_name };
      }
      const { error } = await getAdminClient(env, 'public').rpc('void_sale', { p_schema: schema, p_tx: body.transaction_id, p_by: by.id, p_by_name: by.name, p_store: actor!.storeId });
      if (error) return res.status(400).json({ error: error.message });
      return res.json({ success: true });
    }

    // Settings: cashback percent
    if (path[0] === 'settings' && path[1] === 'loyalty-cashback-percent' && method === 'GET') {
      const { data } = await supabaseAdmin.from('system_settings').select('value').eq('key', 'loyalty_cashback_percent').single();
      return res.json({ percent: data?.value?.percent ?? 5 });
    }

    if (path[0] === 'settings' && path[1] === 'loyalty-cashback-percent' && method === 'PUT') {
      const value = Number(body.percent);
      if (Number.isNaN(value) || value < 0 || value > 100) {
        return res.status(400).json({ error: 'percent must be a number between 0 and 100' });
      }
      await supabaseAdmin.from('system_settings').upsert({ key: 'loyalty_cashback_percent', value: { percent: value }, updated_at: new Date().toISOString() }, { onConflict: 'key' });
      return res.json({ success: true });
    }

    // Loyalty Notifications: list
    if (path[0] === 'loyalty-notifications' && method === 'GET' && !path[1]) {
      const { data, error } = await supabaseAdmin.from('loyalty_notifications').select('*').order('created_at', { ascending: false });
      if (error) return res.status(400).json({ error: error.message });
      return res.json(data);
    }

    // Loyalty Notifications: create
    if (path[0] === 'loyalty-notifications' && path[1] === 'create' && method === 'POST') {
      const { title, body: messageBody, store_id } = body;
      if (!title || !messageBody) return res.status(400).json({ error: 'title and body required' });
      const { data, error } = await supabaseAdmin.from('loyalty_notifications').insert({
        title, body: messageBody, store_id: store_id || null,
      }).select().single();
      if (error) return res.status(400).json({ error: error.message });
      return res.json({ success: true, notification: data });
    }

    // Loyalty Notifications: send
    if (path[0] === 'loyalty-notifications' && path[2] === 'send' && method === 'POST') {
      const { error } = await supabaseAdmin.from('loyalty_notifications').update({ sent_at: new Date().toISOString() }).eq('notification_id', path[1]);
      if (error) return res.status(400).json({ error: error.message });
      return res.json({ success: true });
    }

    // Loyalty Notifications: unseen by store
    if (path[0] === 'loyalty-notifications' && path[1] === 'unseen' && method === 'GET') {
      const storeId = scopeStore(actor!, req.query.store_id);
      if (!storeId || !/^[0-9a-f-]{36}$/i.test(storeId)) return res.status(400).json({ error: 'store_id required' });
      const { data, error } = await supabaseAdmin.from('loyalty_notifications')
        .select('*')
        .or(`store_id.eq.${storeId},store_id.is.null`)
        .not('sent_at', 'is', null)
        .order('created_at', { ascending: false });
      if (error) return res.status(400).json({ error: error.message });
      return res.json(data);
    }

    // ---- Reports: list ----
    if (path[0] === 'reports' && path[1] === 'list' && method === 'GET') {
      const REPORTS = [
        { id: 'sales-summary', title: 'Sales Summary', description: 'Total revenue, transactions, average ticket, discounts, refunds, voids grouped by day/week/month', category: 'Sales' },
        { id: 'sales-by-plu', title: 'Sales by PLU', description: 'Quantity, revenue, discount % per PLU; top/bottom performers', category: 'Sales' },
        { id: 'loyalty', title: 'Loyalty Performance', description: 'Cards issued, active cards, cashback earned/used/redeemed, discount totals', category: 'Loyalty' },
        { id: 'purchase-orders', title: 'Purchase Orders', description: 'PO status, quantities ordered vs received, supplier performance (on-time %)', category: 'Purchasing' },
        { id: 'timesheets', title: 'Timesheets (Clock In/Out)', description: 'Clock-in/out times, hours worked, overtime, missing punches, late/early flags', category: 'Staff' },
        { id: 'stock', title: 'Stock / Inventory', description: 'Current stock, threshold, value, low-stock flag, stock movement (in/out)', category: 'Inventory' },
        { id: 'cogs', title: 'COGS Report', description: 'COGS per PLU, gross margin, margin % (FIFO)', category: 'Financial' },
        { id: 'goods-in', title: 'Goods In (Receiving)', description: 'Received quantities, received date, receiver, PO status, discrepancies', category: 'Inventory' },
        { id: 'plu-list', title: 'PLU Master List', description: 'PLU ID, name, category, EAN, uses_scale, head-office price, per-store prices, active flag', category: 'Lists' },
        { id: 'users-stores', title: 'Users & Stores List', description: 'Users: name, role, PIN status, assigned store, active; Stores: name, address, active', category: 'Lists' },
      ];
      return res.json(REPORTS);
    }

    // ---- Reports: sales-summary ----
    if (path[0] === 'reports' && path[1] === 'sales-summary' && method === 'GET') {
      try {
        const storeId = (req.query as any).store_id as string;
        const dateFrom = (req.query as any).date_from as string || '';
        const dateTo = (req.query as any).date_to as string || '';
        const round2 = (n: number) => Math.round(n * 100) / 100;
        let query = supabaseAdmin.from('sales_transactions').select('*, sale_items(*)').order('created_at').order('transaction_id');
        if (storeId) query = (query as any).eq('store_id', storeId);
        if (dateFrom) query = (query as any).gte('created_at', dayStart(dateFrom));
        if (dateTo) query = (query as any).lte('created_at', dayEnd(dateTo));
        const { data: transactions, error } = await fetchAll(query);
        if (error) return res.status(400).json({ error: error.message });
        const txns = (transactions ?? []) as any[];
        let totalRevenue = 0;
        let txnCount = 0;
        let totalDiscount = 0;
        let voidCount = 0;
        const daily: Record<string, { revenue: number; count: number }> = {};
        for (const tx of txns) {
          if (tx.status === 'void') { voidCount++; continue; }
          const amount = Number(tx.total_amount) || 0;
          const discount = Number(tx.discount_amount) || 0;
          const created = localDate(tx.created_at);
          totalRevenue += amount;
          totalDiscount += discount;
          txnCount++;
          if (!daily[created]) daily[created] = { revenue: 0, count: 0 };
          daily[created].revenue += amount;
          daily[created].count++;
        }
        const avgTicket = txnCount > 0 ? totalRevenue / txnCount : 0;
        const dailyRows = Object.entries(daily).sort(([a], [b]) => a.localeCompare(b)).map(([date, vals]) => ({ date, revenue: round2(vals.revenue), transactions: vals.count }));
        const summary = { total_revenue: round2(totalRevenue), transaction_count: txnCount, average_ticket: round2(avgTicket), total_discount: round2(totalDiscount), void_count: voidCount };
        return res.json({ data: dailyRows, columns: ['date', 'revenue', 'transactions'], summary });
      } catch (err) {
        console.error('Sales summary report error:', err);
        return res.status(500).json({ error: 'Internal server error' });
      }
    }

    // ---- Reports: sales-by-plu ----
    if (path[0] === 'reports' && path[1] === 'sales-by-plu' && method === 'GET') {
      try {
        const storeId = (req.query as any).store_id as string;
        const dateFrom = (req.query as any).date_from as string || '';
        const dateTo = (req.query as any).date_to as string || '';
        const round2 = (n: number) => Math.round(n * 100) / 100;
        let q = supabaseAdmin.from('sales_transactions').select('transaction_id, sale_items(plu_id, plu_name, quantity, unit_price, total_price)').neq('status', 'void').order('created_at').order('transaction_id');
        if (storeId) q = (q as any).eq('store_id', storeId);
        if (dateFrom) q = (q as any).gte('created_at', dayStart(dateFrom));
        if (dateTo) q = (q as any).lte('created_at', dayEnd(dateTo));
        const { data: txns, error } = await fetchAll(q);
        if (error) return res.status(400).json({ error: error.message });
        const map = new Map<string, { plu_id: string | null; plu_name: string; quantity: number; revenue: number; txSet: Set<string>; unitPriceSum: number; count: number }>();
        for (const tx of (txns as any[]) ?? []) {
          for (const si of (tx as any).sale_items ?? []) {
            const key = si.plu_id || si.plu_name;
            const ent = map.get(key) || { plu_id: si.plu_id || null, plu_name: si.plu_name, quantity: 0, revenue: 0, txSet: new Set<string>(), unitPriceSum: 0, count: 0 };
            ent.quantity += Number(si.quantity) || 0;
            ent.revenue += Number(si.total_price) || 0;
            ent.txSet.add((tx as any).transaction_id);
            ent.unitPriceSum += Number(si.unit_price) || 0;
            ent.count++;
            map.set(key, ent);
          }
        }
        const pluIds = Array.from(map.values()).map((v) => v.plu_id).filter(Boolean) as string[];
        const pluMap = new Map<string, string>();
        if (pluIds.length) {
          const { data: plus } = await supabaseAdmin.from('plu').select('plu_id, plu_number').in('plu_id', pluIds);
          for (const p of (plus as any[]) ?? []) pluMap.set(p.plu_id, p.plu_number);
        }
        const rows = Array.from(map.values()).map((v) => ({ plu_number: v.plu_id ? pluMap.get(v.plu_id) || '—' : '—', plu_name: v.plu_name, quantity: Number(v.quantity.toFixed(3)), revenue: round2(v.revenue), transactions: v.txSet.size, avg_price: v.quantity ? round2(v.revenue / v.quantity) : 0 })).sort((a, b) => b.revenue - a.revenue);
        return res.json({ data: rows, columns: ['plu_number', 'plu_name', 'quantity', 'revenue', 'transactions', 'avg_price'] });
      } catch (err) {
        console.error('sales-by-plu report error:', err);
        return res.status(500).json({ error: 'Internal server error' });
      }
    }

    // ---- Reports: loyalty ----
    if (path[0] === 'reports' && path[1] === 'loyalty' && method === 'GET') {
      try {
        const storeId = (req.query as any).store_id as string;
        const dateFrom = (req.query as any).date_from as string || '';
        const dateTo = (req.query as any).date_to as string || '';
        const round2 = (n: number) => Math.round(n * 100) / 100;
        let cardQ = supabaseAdmin.from('loyalty_cards').select('card_id, is_active, cashback_balance, created_at, store_id').order('card_id');
        if (storeId) cardQ = (cardQ as any).eq('store_id', storeId);
        const { data: cards, error: cardErr } = await fetchAll(cardQ);
        if (cardErr) return res.status(400).json({ error: cardErr.message });
        const cardArr = (cards as any[]) ?? [];
        const cardsIssued = cardArr.length;
        const activeCards = cardArr.filter((c) => c.is_active).length;
        const outstanding = cardArr.reduce((s, c) => s + (Number(c.cashback_balance) || 0), 0);
        let cardsInRange = cardsIssued;
        if (dateFrom || dateTo) {
          const from = dateFrom ? new Date(dayStart(dateFrom)).getTime() : 0;
          const to = dateTo ? new Date(dayEnd(dateTo)).getTime() : Infinity;
          cardsInRange = cardArr.filter((c) => { const t = new Date(c.created_at).getTime(); return t >= from && t <= to; }).length;
        }
        let txQ = supabaseAdmin.from('sales_transactions').select('total_amount, discount_amount, cashback_earned, loyalty_card_id, status, created_at, store_id').order('created_at').order('transaction_id');
        if (storeId) txQ = (txQ as any).eq('store_id', storeId);
        if (dateFrom) txQ = (txQ as any).gte('created_at', dayStart(dateFrom));
        if (dateTo) txQ = (txQ as any).lte('created_at', dayEnd(dateTo));
        const { data: txns, error: txErr } = await fetchAll(txQ);
        if (txErr) return res.status(400).json({ error: txErr.message });
        const txArr = (txns as any[]) ?? [];
        const valid = txArr.filter((t) => t.status !== 'void');
        const loyaltyTx = valid.filter((t) => t.loyalty_card_id);
        const totalTx = valid.length;
        const cashbackRedeemed = valid.reduce((s, t) => s + (Number(t.discount_amount) || 0), 0);
        const cashbackEarned = valid.reduce((s, t) => s + (Number(t.cashback_earned) || 0), 0);
        const loyaltyRevenue = loyaltyTx.reduce((s, t) => s + (Number(t.total_amount) || 0), 0);
        const attachRate = totalTx ? (loyaltyTx.length / totalTx) * 100 : 0;
        const rows = [
          { metric: 'Cards Issued', value: cardsIssued },
          { metric: 'Active Cards', value: activeCards },
          { metric: 'Cards Issued (in range)', value: cardsInRange },
          { metric: 'Outstanding Liability (£)', value: round2(outstanding) },
          { metric: 'Total Transactions', value: totalTx },
          { metric: 'Loyalty Transactions', value: loyaltyTx.length },
          { metric: 'Attach Rate (%)', value: Number(attachRate.toFixed(1)) },
          { metric: 'Cashback Redeemed (£)', value: round2(cashbackRedeemed) },
          { metric: 'Cashback Earned (£)', value: round2(cashbackEarned) },
          { metric: 'Net Cashback (£)', value: round2(cashbackEarned - cashbackRedeemed) },
          { metric: 'Loyalty Revenue (£)', value: round2(loyaltyRevenue) },
        ];
        return res.json({ data: rows, columns: ['metric', 'value'] });
      } catch (err) {
        console.error('loyalty report error:', err);
        return res.status(500).json({ error: 'Internal server error' });
      }
    }

    // ---- Reports: purchase-orders ----
    if (path[0] === 'reports' && path[1] === 'purchase-orders' && method === 'GET') {
      try {
        const storeId = (req.query as any).store_id as string;
        const dateFrom = (req.query as any).date_from as string || '';
        const dateTo = (req.query as any).date_to as string || '';
        let q = supabaseAdmin.from('purchase_orders').select('po_id, po_number, status, total_cost, created_at, delivered_date, received_at, expected_delivery_date, store_id, supplier_id, suppliers(name), stores(name), purchase_order_items(quantity_ordered, quantity_received)');
        if (storeId) q = (q as any).eq('store_id', storeId);
        if (dateFrom) q = (q as any).gte('created_at', dayStart(dateFrom));
        if (dateTo) q = (q as any).lte('created_at', dayEnd(dateTo));
        const { data, error } = await fetchAll((q as any).order('created_at', { ascending: false }));
        if (error) return res.status(400).json({ error: error.message });
        const rows = ((data as any[]) ?? []).map((po: any) => { const items = po.purchase_order_items ?? []; const qtyOrdered = items.reduce((s: number, it: any) => s + (Number(it.quantity_ordered) || 0), 0); const qtyReceived = items.reduce((s: number, it: any) => s + (Number(it.quantity_received) || 0), 0); return { po_number: po.po_number, supplier: po.suppliers?.name || '—', store: po.stores?.name || po.store_id?.slice(0, 8) || '—', status: po.status, total_cost: po.total_cost, qty_ordered: Number(qtyOrdered.toFixed(3)), qty_received: Number(qtyReceived.toFixed(3)), shortage: Number((qtyOrdered - qtyReceived).toFixed(3)), expected_delivery: po.expected_delivery_date || '—', delivered_date: po.delivered_date || '—', created_at: po.created_at ? localDate(po.created_at) : '—' }; });
        return res.json({ data: rows, columns: ['po_number', 'supplier', 'store', 'status', 'total_cost', 'qty_ordered', 'qty_received', 'shortage', 'expected_delivery', 'delivered_date', 'created_at'] });
      } catch (err) { console.error('purchase-orders report error:', err); return res.status(500).json({ error: 'Internal server error' }); }
    }

    // ---- Reports: timesheets ----
    if (path[0] === 'reports' && path[1] === 'timesheets' && method === 'GET') {
      try {
        const storeId = (req.query as any).store_id as string;
        const dateFrom = (req.query as any).date_from as string || '';
        const dateTo = (req.query as any).date_to as string || '';
        let q = supabaseAdmin.from('staff_timesheets').select('timesheet_id, clock_in, clock_out, store_id, user_id, users(full_name), stores(name)').order('clock_in', { ascending: false });
        if (storeId) q = (q as any).eq('store_id', storeId);
        if (dateFrom) q = (q as any).gte('clock_in', dayStart(dateFrom));
        if (dateTo) q = (q as any).lte('clock_in', dayEnd(dateTo));
        const { data, error } = await fetchAll(q);
        if (error) return res.status(400).json({ error: error.message });
        const rows = ((data as any[]) ?? []).map((ts: any) => {
          const clockIn = ts.clock_in ? new Date(ts.clock_in) : null;
          const clockOut = ts.clock_out ? new Date(ts.clock_out) : null;
          let hours: number | string = '—'; let breakMins = 0; let overtime = 0; let flag = '';
          if (clockIn && clockOut) { const grossH = (clockOut.getTime() - clockIn.getTime()) / 3600000; if (grossH > 6) breakMins = 30; else if (grossH > 4) breakMins = 15; const netH = Math.max(0, grossH - breakMins / 60); hours = Number(netH.toFixed(2)); overtime = netH > 8 ? Number((netH - 8).toFixed(2)) : 0; } else if (clockIn && !clockOut) flag = 'missing punch';
          return { date: clockIn ? localDate(clockIn) : '—', user: (ts as any).users?.full_name || ts.user_id?.slice(0, 8) || '—', store: (ts as any).stores?.name || ts.store_id?.slice(0, 8) || '—', clock_in: clockIn ? localDateTime(clockIn) : '—', clock_out: clockOut ? localDateTime(clockOut) : '—', break_mins: breakMins, hours, overtime, flag };
        });
        return res.json({ data: rows, columns: ['date', 'user', 'store', 'clock_in', 'clock_out', 'break_mins', 'hours', 'overtime', 'flag'] });
      } catch (err) { console.error('timesheets report error:', err); return res.status(500).json({ error: 'Internal server error' }); }
    }

    // ---- Reports: stock ----
    if (path[0] === 'reports' && path[1] === 'stock' && method === 'GET') {
      try {
        const storeId = (req.query as any).store_id as string;
        const round2 = (n: number) => Math.round(n * 100) / 100;
        let q = supabaseAdmin.from('inventory').select('product_id, store_id, plu_id, stock_quantity, price, name, barcode_qr, plu(plu_number, name, uses_scale, ean, plu_categories(name)), stores(name)').order('product_id');
        if (storeId) q = (q as any).eq('store_id', storeId);
        const { data, error } = await fetchAll(q);
        if (error) return res.status(400).json({ error: error.message });
        const rows = ((data as any[]) ?? []).map((inv: any) => { const pluNum = inv.plu?.plu_number || '—'; const pluName = inv.plu?.name || inv.name || '—'; const category = inv.plu?.plu_categories?.name || 'Uncategorised'; const qty = Number(inv.stock_quantity) || 0; const price = Number(inv.price) || 0; const value = round2(qty * price); const low = qty <= 5; return { plu_number: pluNum, plu_name: pluName, category, store: inv.stores?.name || inv.store_id?.slice(0, 8) || '—', stock_quantity: qty, price, stock_value: value, low_stock: low ? 'YES' : 'NO' }; });
        return res.json({ data: rows, columns: ['plu_number', 'plu_name', 'category', 'store', 'stock_quantity', 'price', 'stock_value', 'low_stock'] });
      } catch (err) { console.error('stock report error:', err); return res.status(500).json({ error: 'Internal server error' }); }
    }

    // ---- Reports: cogs (FIFO) ----
    if (path[0] === 'reports' && path[1] === 'cogs' && method === 'GET') {
      try {
        const storeId = (req.query as any).store_id as string;
        const dateFrom = (req.query as any).date_from as string || '';
        const dateTo = (req.query as any).date_to as string || '';
        const round2 = (n: number) => Math.round(n * 100) / 100;
        const fifoCogs = (layers: Array<{ qty: number; cost: number }>, salesQty: number) => { let rem = salesQty; let cogs = 0; const l = layers.map((x) => ({ ...x })); for (const lay of l) { if (rem <= 0) break; if (lay.qty <= 0) continue; const c = Math.min(lay.qty, rem); cogs += c * lay.cost; lay.qty -= c; rem -= c; } return { cogs: round2(cogs), remaining: l.filter((x) => x.qty > 1e-9) }; };
        const buildLayers = (items: any[]) => { const m = new Map<string, Array<{ qty: number; cost: number; date: string }>>(); for (const it of items) { if (!it.plu_id || (Number(it.quantity_received) || 0) <= 0) continue; const date = it.purchase_orders?.delivered_date || it.purchase_orders?.received_at || new Date().toISOString(); const arr = m.get(it.plu_id) || []; arr.push({ qty: Number(it.quantity_received), cost: Number(it.cost_price_at_order) || 0, date }); m.set(it.plu_id, arr); } for (const a of m.values()) a.sort((x, y) => new Date(x.date).getTime() - new Date(y.date).getTime()); return m; };
        let poQ = supabaseAdmin.from('purchase_order_items').select('plu_id, quantity_received, cost_price_at_order, purchase_orders!inner(delivered_date, received_at, status, store_id)').order('po_item_id');
        poQ = (poQ as any).in('purchase_orders.status', ['received', 'partially_received']);
        if (storeId) poQ = (poQ as any).eq('purchase_orders.store_id', storeId);
        const { data: poItems, error: poErr } = await fetchAll(poQ);
        if (poErr) return res.status(400).json({ error: poErr.message });
        const layersMap = buildLayers((poItems as any[]) ?? []);
        let txQ = supabaseAdmin.from('sales_transactions').select('transaction_id, created_at, sale_items(plu_id, plu_name, quantity, total_price)').neq('status', 'void').order('created_at').order('transaction_id');
        if (storeId) txQ = (txQ as any).eq('store_id', storeId);
        // Sales before the period are read too: they used up the oldest stock first
        const fromMs = dateFrom ? Date.parse(dayStart(dateFrom)) : 0;
        if (dateTo) txQ = (txQ as any).lte('created_at', dayEnd(dateTo));
        const { data: txns, error: txErr } = await fetchAll(txQ);
        if (txErr) return res.status(400).json({ error: txErr.message });
        const agg = new Map<string, { plu_name: string; qty: number; revenue: number; cogs: number }>();
        const mutable = new Map<string, Array<{ qty: number; cost: number; date: string }>>();
        for (const [k, v] of layersMap) mutable.set(k, v.map((l) => ({ ...l })));
        for (const tx of (txns as any[]) ?? []) {
          for (const si of (tx as any).sale_items ?? []) {
            const key = si.plu_id || si.plu_name;
            const qty = Number(si.quantity) || 0;
            const rev = Number(si.total_price) || 0;
            const layers = si.plu_id ? mutable.get(si.plu_id) || [] : [];
            let cogs = 0;
            if (layers.length && si.plu_id) { const r = fifoCogs(layers as any, qty); cogs = r.cogs; mutable.set(si.plu_id, r.remaining as any); }
            if (Date.parse(tx.created_at) < fromMs) continue;
            const ent = agg.get(key) || { plu_name: si.plu_name, qty: 0, revenue: 0, cogs: 0 };
            ent.qty += qty; ent.revenue += rev; ent.cogs += cogs; agg.set(key, ent);
          }
        }
        const pluIds = Array.from(agg.keys()).filter((k) => /^[0-9a-f-]{36}$/.test(k));
        const pluNumMap = new Map<string, string>();
        if (pluIds.length) { const { data: plus } = await supabaseAdmin.from('plu').select('plu_id, plu_number').in('plu_id', pluIds); for (const p of (plus as any[]) ?? []) pluNumMap.set(p.plu_id, p.plu_number); }
        const rows = Array.from(agg.entries()).map(([key, v]) => { const margin = round2(v.revenue - v.cogs); const marginPct = v.revenue ? Number(((margin / v.revenue) * 100).toFixed(1)) : 0; return { plu_number: pluNumMap.get(key) || (key.length === 36 ? '—' : key), plu_name: v.plu_name, quantity: Number(v.qty.toFixed(3)), revenue: round2(v.revenue), cogs: round2(v.cogs), margin, margin_pct: marginPct }; }).sort((a, b) => b.revenue - a.revenue);
        return res.json({ data: rows, columns: ['plu_number', 'plu_name', 'quantity', 'revenue', 'cogs', 'margin', 'margin_pct'] });
      } catch (err) { console.error('cogs report error:', err); return res.status(500).json({ error: 'Internal server error' }); }
    }

    // ---- Reports: goods-in ----
    if (path[0] === 'reports' && path[1] === 'goods-in' && method === 'GET') {
      try {
        const storeId = (req.query as any).store_id as string;
        const dateFrom = (req.query as any).date_from as string || '';
        const dateTo = (req.query as any).date_to as string || '';
        let q = supabaseAdmin.from('purchase_orders').select('po_number, status, delivered_date, received_at, stores(name), suppliers(name), purchase_order_items(quantity_ordered, quantity_received, plu(plu_number, name))').in('status', ['received', 'partially_received']);
        if (storeId) q = (q as any).eq('store_id', storeId);
        if (dateFrom) q = (q as any).gte('delivered_date', dateFrom);
        if (dateTo) q = (q as any).lte('delivered_date', dateTo);
        const { data, error } = await fetchAll((q as any).order('delivered_date', { ascending: false }));
        if (error) return res.status(400).json({ error: error.message });
        const rows: any[] = [];
        for (const po of (data as any[]) ?? []) {
          for (const poi of po.purchase_order_items ?? []) {
            const ordered = Number(poi.quantity_ordered) || 0;
            const received = Number(poi.quantity_received) || 0;
            rows.push({ po_number: po.po_number, supplier: po.suppliers?.name || '—', store: po.stores?.name || '—', plu_number: poi.plu?.plu_number || '—', plu_name: poi.plu?.name || '—', ordered, received, shortage: Number((ordered - received).toFixed(3)), status: po.status, delivered_date: po.delivered_date || (po.received_at ? localDate(po.received_at) : '—') });
          }
          if (!(po.purchase_order_items ?? []).length) rows.push({ po_number: po.po_number, supplier: po.suppliers?.name || '—', store: po.stores?.name || '—', plu_number: '—', plu_name: '—', ordered: 0, received: 0, shortage: 0, status: po.status, delivered_date: po.delivered_date || '—' });
        }
        return res.json({ data: rows, columns: ['po_number', 'supplier', 'store', 'plu_number', 'plu_name', 'ordered', 'received', 'shortage', 'status', 'delivered_date'] });
      } catch (err) { console.error('goods-in report error:', err); return res.status(500).json({ error: 'Internal server error' }); }
    }

    // ---- Reports: plu-list ----
    if (path[0] === 'reports' && path[1] === 'plu-list' && method === 'GET') {
      try {
        const { data, error } = await supabaseAdmin.from('plu').select('plu_id, plu_number, name, ean, uses_scale, vat_class, headoffice_price, store_001, store_002, store_003, store_004, store_005, store_006, store_007, store_008, store_009, plu_categories(name)').order('plu_number');
        if (error) return res.status(400).json({ error: error.message });
        const rows = ((data as any[]) ?? []).map((p: any) => ({ plu_number: p.plu_number, name: p.name, category: p.plu_categories?.name || 'Uncategorised', ean: p.ean || '—', uses_scale: p.uses_scale ? 'YES' : 'NO', vat_class: p.vat_class, headoffice_price: p.headoffice_price }));
        return res.json({ data: rows, columns: ['plu_number', 'name', 'category', 'ean', 'uses_scale', 'vat_class', 'headoffice_price'] });
      } catch (err) { console.error('plu-list report error:', err); return res.status(500).json({ error: 'Internal server error' }); }
    }

    // ---- Reports: users-stores ----
    if (path[0] === 'reports' && path[1] === 'users-stores' && method === 'GET') {
      try {
        const { data: users, error: uErr } = await supabaseAdmin.from('users').select('user_id, full_name, email, role, pin_hash, is_active, assigned_store_id, stores!assigned_store_id(name)').order('full_name');
        if (uErr) return res.status(400).json({ error: uErr.message });
        const { data: stores, error: sErr } = await supabaseAdmin.from('stores').select('store_id, name, address, is_active').order('name');
        if (sErr) return res.status(400).json({ error: sErr.message });
        const userRows = ((users as any[]) ?? []).map((u: any) => ({ type: 'USER', name: u.full_name, email: u.email || '—', role: u.role, pin: u.pin_hash ? 'YES' : 'NO', store: (u as any).stores?.name || u.assigned_store_id?.slice(0, 8) || '—', active: u.is_active ? 'YES' : 'NO' }));
        const storeRows = ((stores as any[]) ?? []).map((s: any) => ({ type: 'STORE', name: s.name, email: s.address || '—', role: '—', pin: '—', store: s.name, active: s.is_active ? 'YES' : 'NO' }));
        const rows = [...userRows, ...storeRows];
        return res.json({ data: rows, columns: ['type', 'name', 'email', 'role', 'pin', 'store', 'active'] });
      } catch (err) { console.error('users-stores report error:', err); return res.status(500).json({ error: 'Internal server error' }); }
    }

    // ---- Reports: other reports (not yet implemented) ----
    if (path[0] === 'reports' && method === 'GET') {
      return res.status(404).json({ error: 'Report not yet implemented — coming soon' });
    }

    // ---- Admin: list tenants ----
    if (path[0] === 'admin' && path[1] === 'tenants' && path.length === 2 && method === 'GET') {
      const { data: tenants } = await supabaseAdmin.from('tenants').select('*').order('created_at', { ascending: false });
      const { data: subs } = await supabaseAdmin.from('tenant_subscriptions').select('*, plans(name)');
      const subMap = new Map((subs || []).map((s: any) => [s.tenant_id, s]));
      const enriched = (tenants || []).map((t: any) => ({
        ...t,
        plan_name: subMap.get(t.tenant_id)?.plans?.name || null,
        subscription_status: subMap.get(t.tenant_id)?.status || null,
      }));
      return res.json(enriched);
    }

    // ---- Admin: update tenant ----
    if (path[0] === 'admin' && path[1] === 'tenants' && path[2] && path.length === 3 && method === 'PUT') {
      const { data: existing } = await supabaseAdmin.from('tenants').select('tenant_id').eq('tenant_id', path[2]).maybeSingle();
      if (!existing) return res.status(404).json({ error: 'Tenant not found' });

      const update: Record<string, any> = {};
      if (body.name !== undefined) update.name = String(body.name).trim();
      if (body.domain !== undefined) update.domain = body.domain ? String(body.domain).trim() : null;
      if (body.is_active !== undefined) update.is_active = !!body.is_active;
      if (body.slug !== undefined) {
        const slug = String(body.slug).trim().toLowerCase();
        if (!/^[a-z0-9_-]+$/.test(slug)) {
          return res.status(400).json({ error: 'Slug can only contain lowercase letters, numbers, hyphens, and underscores' });
        }
        const { data: clash } = await supabaseAdmin.from('tenants').select('tenant_id').eq('slug', slug).neq('tenant_id', path[2]).maybeSingle();
        if (clash) return res.status(400).json({ error: 'Slug already in use by another tenant' });
        update.slug = slug;
      }
      if (body.plan_id !== undefined && body.plan_id) update.plan_id = body.plan_id;

      if (Object.keys(update).length === 0) return res.status(400).json({ error: 'No fields to update' });

      const { error: updError } = await supabaseAdmin.from('tenants').update(update).eq('tenant_id', path[2]);
      if (updError) return res.status(400).json({ error: updError.message });

      if (update.plan_id) {
        const { data: sub } = await supabaseAdmin.from('tenant_subscriptions').select('subscription_id').eq('tenant_id', path[2]).maybeSingle();
        if (sub) {
          const { error: subError } = await supabaseAdmin.from('tenant_subscriptions')
            .update({ plan_id: update.plan_id, status: 'active', starts_at: new Date().toISOString() })
            .eq('subscription_id', sub.subscription_id);
          if (subError) return res.status(400).json({ error: subError.message });
        } else {
          const { error: subError } = await supabaseAdmin.from('tenant_subscriptions')
            .insert({ tenant_id: path[2], plan_id: update.plan_id, status: 'active' });
          if (subError) return res.status(400).json({ error: subError.message });
        }
      }
      return res.json({ success: true });
    }

    // ---- App: get current tenant info (by tenant_schema or slug) ----
    if (path[0] === 'app' && path[1] === 'tenant-info' && method === 'GET') {
      const schema = (req.query.tenant_schema as string) || '';
      const slug = (req.query.slug as string) || '';
      if (!schema && !slug) return res.status(400).json({ error: 'tenant_schema or slug required' });
      const pub = getSupabaseAdmin();
      let q = pub.from('tenants').select('name, slug, schema_name').eq('is_active', true);
      if (schema) q = q.eq('schema_name', schema);
      else q = q.eq('slug', slug);
      const { data: tenant, error } = await q.maybeSingle();
      if (error) return res.status(500).json({ error: error.message });
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      return res.json(tenant);
    }

    // ---- Public: list active tenants (for loyalty registration) ----
    if (path[0] === 'public' && path[1] === 'tenants' && method === 'GET') {
      const { data, error } = await supabaseAdmin.from('tenants')
        .select('tenant_id, name, slug')
        .eq('is_active', true)
        .order('name');
      if (error) return res.status(500).json({ error: error.message });
      return res.json(data || []);
    }

    // ---- Admin: invite tenant main user (when none exists) ----
    if (path[0] === 'admin' && path[1] === 'tenants' && path[2] && path.length === 4 && path[3] === 'main-user' && method === 'POST') {
      const { data: tenant } = await supabaseAdmin.from('tenants').select('*').eq('tenant_id', path[2]).maybeSingle();
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      const { email, full_name } = body;
      if (!email || !full_name) return res.status(400).json({ error: 'email and full_name required' });

      const { data: authUsers } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      const existing = (authUsers?.users || []).find((u: any) => u.user_metadata?.tenant_schema === tenant.schema_name);
      if (existing) return res.status(400).json({ error: 'This tenant already has a main user' });

      const { data: inviteData, error: inviteError } = await supabaseAdmin.auth.admin.inviteUserByEmail(email, {
        data: { ...mergeTenantSchema({}, tenant.schema_name), is_tenant_admin: true, full_name },
        redirectTo: process.env.APP_URL || req.headers.origin || undefined,
      });
      if (inviteError) return res.status(400).json({ error: inviteError.message });

      let warning: string | null = null;
      try {
        const tenantAdmin = getSupabaseAdmin(tenant.schema_name);
        const { error: dbError } = await tenantAdmin.from('users').insert({
          user_id: inviteData?.user?.id,
          username: email.split('@')[0],
          email,
          full_name,
          role: 'super_user',
          is_active: true,
        });
        if (dbError) warning = `Invite sent, but tenant profile could not be created: ${dbError.message}`;
      } catch (e) {
        warning = `Invite sent, but tenant profile could not be created: ${(e as Error).message}`;
      }
      return res.json({ success: true, user_id: inviteData?.user?.id, ...(warning ? { warning } : {}) });
    }

    // ---- Admin: get tenant main user ----
    if (path[0] === 'admin' && path[1] === 'tenants' && path[2] && path.length === 4 && path[3] === 'main-user' && method === 'GET') {
      const { data: tenant } = await supabaseAdmin.from('tenants').select('*').eq('tenant_id', path[2]).maybeSingle();
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });

      let dbRow: any = null;
      try {
        const tenantAdmin = getSupabaseAdmin(tenant.schema_name);
        const { data, error } = await tenantAdmin.from('users')
          .select('user_id, email, username, full_name, role, is_active, requires_password_change')
          .eq('role', 'super_user').order('created_at', { ascending: true }).limit(1).maybeSingle();
        if (!error && data) dbRow = data;
      } catch { /* tenant schema may not exist yet */ }

      const { data: authUsers } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      const metaMatch = (authUsers?.users || []).find((u: any) => u.user_metadata?.tenant_schema === tenant.schema_name);
      const authUser = dbRow
        ? (authUsers?.users || []).find((u: any) => u.id === dbRow.user_id) || metaMatch
        : metaMatch;

      if (!authUser && !dbRow) return res.status(404).json({ error: 'No main user found for this tenant' });

      return res.json({
        user_id: dbRow?.user_id || authUser?.id,
        email: dbRow?.email || authUser?.email,
        full_name: dbRow?.full_name || authUser?.user_metadata?.full_name || '',
        username: dbRow?.username || (authUser?.email ? authUser.email.split('@')[0] : ''),
        role: dbRow?.role || 'super_user',
        is_active: dbRow?.is_active ?? true,
        requires_password_change: !!dbRow?.requires_password_change,
        auth: {
          confirmed_at: authUser?.confirmed_at || null,
          last_sign_in_at: authUser?.last_sign_in_at || null,
          invited_at: authUser?.created_at || null,
        },
      });
    }

    // ---- Admin: update tenant main user ----
    if (path[0] === 'admin' && path[1] === 'tenants' && path[2] && path.length === 4 && path[3] === 'main-user' && method === 'PUT') {
      const { data: tenant } = await supabaseAdmin.from('tenants').select('schema_name').eq('tenant_id', path[2]).maybeSingle();
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      const { user_id, full_name, username, email, is_active } = body;
      if (!user_id || !full_name || !username || !email) {
        return res.status(400).json({ error: 'user_id, full_name, username, and email required' });
      }
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user_id)) {
        return res.status(400).json({ error: 'Invalid user_id' });
      }

      const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(user_id);
      if (!authUser?.user) return res.status(404).json({ error: 'Auth user not found' });

      // Proactively detect email conflicts before calling updateUserById:
      // GoTrue can return a generic "Error updating user" message on conflicts,
      // so check the target email up front for a deterministic result.
      const emailChanged = email.toLowerCase() !== (authUser.user.email || '').toLowerCase();
      if (emailChanged) {
        const { data: authUsers } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });
        const conflicting = (authUsers?.users || []).find(
          (u: any) => u.email?.toLowerCase() === email.toLowerCase() && u.id !== user_id,
        );
        if (conflicting) return emailConflictResponse(res, conflicting);
      }

      const authUpdate: any = { user_metadata: { ...(authUser.user.user_metadata || {}), full_name } };
      if (emailChanged) authUpdate.email = email;
      const { error: authError } = await supabaseAdmin.auth.admin.updateUserById(user_id, authUpdate);
      if (authError) {
        // Fallback: if the update failed while changing the email, re-check for
        // a conflict (the error message may not clearly indicate one).
        if (emailChanged) {
          const { data: authUsers } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });
          const conflicting = (authUsers?.users || []).find(
            (u: any) => u.email?.toLowerCase() === email.toLowerCase() && u.id !== user_id,
          );
          if (conflicting) return emailConflictResponse(res, conflicting);
        }
        return res.status(400).json({ error: authError.message });
      }

      let warning: string | null = null;
      try {
        const tenantAdmin = getSupabaseAdmin(tenant.schema_name);
        const { error: dbError } = await tenantAdmin.from('users')
          .update({ full_name, username, email, is_active: !!is_active })
          .eq('user_id', user_id);
        if (dbError) warning = `Auth user updated, but tenant profile could not be updated: ${dbError.message}`;
      } catch (e) {
        warning = `Auth user updated, but tenant profile could not be updated: ${(e as Error).message}`;
      }
      return res.json({ success: true, ...(warning ? { warning } : {}) });
    }

    // ---- Admin: reassign main user to an existing auth user ----
    if (path[0] === 'admin' && path[1] === 'tenants' && path[2] && path[3] === 'main-user' && path[4] === 'reassign' && method === 'POST') {
      const { data: tenant } = await supabaseAdmin.from('tenants').select('schema_name').eq('tenant_id', path[2]).maybeSingle();
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      const { existing_user_id } = body;
      if (!existing_user_id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(existing_user_id)) {
        return res.status(400).json({ error: 'existing_user_id (UUID) required' });
      }

      // Get the existing auth user
      const { data: existingUser, error: getUserError } = await supabaseAdmin.auth.admin.getUserById(existing_user_id);
      if (getUserError || !existingUser?.user) return res.status(404).json({ error: 'Existing user not found' });

      const user = existingUser.user;
      const oldTenantSchema = user.user_metadata?.tenant_schema;

      // Update the existing user's metadata to point to this tenant
      const { error: updateMetaError } = await supabaseAdmin.auth.admin.updateUserById(existing_user_id, {
        user_metadata: {
          ...mergeTenantSchema(user.user_metadata || {}, tenant.schema_name),
          is_tenant_admin: true,
        },
      });
      if (updateMetaError) return res.status(400).json({ error: updateMetaError.message });

      // Deactivate the previous main user for this tenant (if different from the new one)
      if (oldTenantSchema && oldTenantSchema !== tenant.schema_name) {
        try {
          const oldTenantAdmin = getSupabaseAdmin(oldTenantSchema);
          await oldTenantAdmin.from('users')
            .update({ is_active: false })
            .eq('role', 'super_user');
        } catch {
          // old tenant schema may not exist or other error - ignore
        }
      }

      // Create/update the tenant profile for the new main user
      let warning: string | null = null;
      try {
        const tenantAdmin = getSupabaseAdmin(tenant.schema_name);
        const { error: dbError } = await tenantAdmin.from('users').upsert({
          user_id: existing_user_id,
          username: user.email?.split('@')[0] || 'user',
          email: user.email,
          full_name: user.user_metadata?.full_name || '',
          role: 'super_user',
          is_active: true,
        }, { onConflict: 'user_id' });
        if (dbError) warning = `Main user reassigned, but tenant profile could not be created/updated: ${dbError.message}`;
      } catch (e) {
        warning = `Main user reassigned, but tenant profile could not be created/updated: ${(e as Error).message}`;
      }

      // If user is unconfirmed, send invitation email
      if (!user.confirmed_at) {
        const { error: inviteError } = await supabaseAdmin.auth.admin.inviteUserByEmail(user.email!, {
          data: { ...mergeTenantSchema({}, tenant.schema_name), is_tenant_admin: true },
          redirectTo: process.env.APP_URL || req.headers.origin || undefined,
        });
        if (inviteError) warning = (warning ? warning + '; ' : '') + `Invitation failed: ${inviteError.message}`;
      }

      return res.json({ success: true, user_id: existing_user_id, ...(warning ? { warning } : {}) });
    }

    // ---- Admin: resend tenant main user access email ----
    if (path[0] === 'admin' && path[1] === 'tenants' && path[2] && path[3] === 'main-user' && path[4] === 'resend-invite' && method === 'POST') {
      const { data: tenant } = await supabaseAdmin.from('tenants').select('schema_name').eq('tenant_id', path[2]).maybeSingle();
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      const { data: authUsers } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      const authUser = (authUsers?.users || []).find((u: any) => u.user_metadata?.tenant_schema === tenant.schema_name);
      if (!authUser) return res.status(404).json({ error: 'No main user found for this tenant' });

      if (!authUser.confirmed_at) {
        const { error: inviteError } = await supabaseAdmin.auth.admin.inviteUserByEmail(authUser.email!, {
          data: { ...mergeTenantSchema({}, tenant.schema_name), is_tenant_admin: true },
          redirectTo: process.env.APP_URL || req.headers.origin || undefined,
        });
        if (inviteError) return res.status(400).json({ error: inviteError.message });
        return res.json({ success: true, method: 'invite' });
      }

      const anon = createClient(process.env.VITE_SUPABASE_URL || '', process.env.VITE_SUPABASE_ANON_KEY || '');
      const { error: resetError } = await anon.auth.resetPasswordForEmail(authUser.email!, {
        redirectTo: process.env.APP_URL || req.headers.origin || undefined,
      });
      if (resetError) return res.status(400).json({ error: resetError.message });
      return res.json({ success: true, method: 'recovery' });
    }

    // ---- Admin: reset tenant main user password ----
    if (path[0] === 'admin' && path[1] === 'tenants' && path[2] && path[3] === 'main-user' && path[4] === 'reset-password' && method === 'POST') {
      const { user_id, new_password } = body;
      if (!user_id || !new_password) return res.status(400).json({ error: 'user_id and new_password required' });
      if (new_password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user_id)) {
        return res.status(400).json({ error: 'Invalid user_id' });
      }
      const { data: tenant } = await supabaseAdmin.from('tenants').select('schema_name').eq('tenant_id', path[2]).maybeSingle();
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });

      const { error: authError } = await supabaseAdmin.auth.admin.updateUserById(user_id, { password: new_password });
      if (authError) return res.status(400).json({ error: authError.message });

      let warning: string | null = null;
      try {
        const tenantAdmin = getSupabaseAdmin(tenant.schema_name);
        const { error: dbError } = await tenantAdmin.from('users')
          .update({ requires_password_change: true }).eq('user_id', user_id);
        if (dbError) warning = `Password updated, but force-change flag could not be set: ${dbError.message}`;
      } catch (e) {
        warning = `Password updated, but force-change flag could not be set: ${(e as Error).message}`;
      }
      return res.json({ success: true, ...(warning ? { warning } : {}) });
    }

    // ---- Admin: list stores for a given tenant schema ----
    if (path[0] === 'admin' && path[1] === 'stores' && method === 'GET') {
      const schema = (req.query as any).schema as string;
      if (!schema) return res.status(400).json({ error: 'schema query param required' });
      if (identity?.kind === 'pos' && identity.payload.role !== 'super_admin' && identity.payload.schema !== schema) {
        return res.status(403).json({ error: 'Not a member of this tenant' });
      }
      await assertTenant(env, schema);
      const tenantAdmin = getSupabaseAdmin(schema);
      const { data, error } = await tenantAdmin.from('stores').select('*').eq('is_active', true).order('name');
      if (error) return res.status(500).json({ error: error.message });
      return res.json(data);
    }

    // ---- Admin: provision tenant ----
    if (path[0] === 'admin' && path[1] === 'provision-tenant' && method === 'POST') {
      const { name, slug, plan_id, admin_email, admin_name } = body;
      if (!name || !slug || !plan_id || !admin_email || !admin_name) {
        return res.status(400).json({ error: 'All fields required' });
      }
      const { data: tenantId, error: provisionError } = await supabaseAdmin.rpc('provision_tenant', {
        p_tenant_name: name, p_slug: slug, p_plan_id: plan_id,
      });
      if (provisionError) return res.status(400).json({ error: provisionError.message });
      const schemaName = `tenant_${tenantId?.toString().replace(/-/g, '')}`;
      const { data: inviteData, error: inviteError } = await supabaseAdmin.auth.admin.inviteUserByEmail(admin_email, {
        data: { ...mergeTenantSchema({}, schemaName), is_tenant_admin: true },
        redirectTo: process.env.APP_URL || req.headers.origin || undefined,
      });
      if (inviteError) {
        return res.json({ tenant_id: tenantId, warning: `Tenant created but invite failed: ${inviteError.message}` });
      }
      if (inviteData?.user) {
        const tenantAdmin = createClient(process.env.VITE_SUPABASE_URL || '', process.env.SERVICE_ROLE || '', {
          auth: { autoRefreshToken: false, persistSession: false },
          db: { schema: schemaName },
        });
        await tenantAdmin.from('users').insert({
          user_id: inviteData.user.id,
          username: admin_email.split('@')[0],
          email: admin_email,
          full_name: admin_name,
          role: 'super_user',
          is_active: true,
        });
      }
      return res.json({ tenant_id: tenantId, message: 'Tenant provisioned successfully' });
    }

    // ---- Admin: list super users (no pin_hash) ----
    if (path[0] === 'admin' && path[1] === 'super-users' && method === 'GET') {
      const { data, error } = await supabaseAdmin.from('super_users').select('super_user_id, email, full_name, role, is_active, created_at').order('created_at', { ascending: false });
      if (error) return res.status(400).json({ error: error.message });
      return res.json(data);
    }

    // ---- Admin: invite super user ----
    if (path[0] === 'admin' && path[1] === 'super-users' && path[2] === 'invite' && method === 'POST') {
      const { email, full_name, role } = body;
      if (!email || !full_name || !role) {
        return res.status(400).json({ error: 'email, full_name, and role required' });
      }
      const { data: inviteData, error: inviteError } = await supabaseAdmin.auth.admin.inviteUserByEmail(email, {
        data: { is_super_admin: role === 'super_admin', is_support: role === 'support', full_name },
        redirectTo: process.env.APP_URL || req.headers.origin || undefined,
      });
      if (inviteError) return res.status(400).json({ error: inviteError.message });
      if (!inviteData?.user) return res.status(400).json({ error: 'Failed to create user' });
      const { error: insertError } = await supabaseAdmin.from('super_users').insert({
        super_user_id: inviteData.user.id, email, full_name, role, is_active: true,
      });
      if (insertError) return res.status(400).json({ error: insertError.message });
      return res.json({ success: true, super_user_id: inviteData.user.id });
    }

    // ---- Admin: list plans ----
    if (path[0] === 'admin' && path[1] === 'plans' && method === 'GET') {
      const { data, error } = await supabaseAdmin.from('plans').select('*').order('price');
      if (error) return res.status(400).json({ error: error.message });
      return res.json(data);
    }

    // ---- Admin: my account ----
    if (route === 'admin/settings/me') {
      const uid = identity?.kind === 'jwt' ? identity.user.id : null;
      if (method === 'GET') {
        const { data } = await supabaseAdmin.from('super_users').select('full_name, pin_hash').eq('super_user_id', uid).maybeSingle();
        return res.json({ full_name: data?.full_name, pin_is_set: !!data?.pin_hash });
      }
      if (method === 'PUT') {
        const full_name = String(body.full_name || '').trim();
        if (!full_name) return res.status(400).json({ error: 'Name is required' });
        const { error } = await supabaseAdmin.from('super_users').update({ full_name }).eq('super_user_id', uid);
        if (error) return res.status(400).json({ error: error.message });
        return res.json({ success: true });
      }
    }

    // ---- Admin: device catalogue (super admins add new scales, printers...) ----
    if (route === 'admin/device-profiles') {
      if (method === 'GET') return res.json(await deviceProfiles(env, true));
      if (method === 'PUT') return res.json(await saveDeviceProfile(env, body));
    }

    // ---- Admin: change PIN (4-8 digits, salted hash, own row only) ----
    if (path[0] === 'admin' && path[1] === 'settings' && path[2] === 'change-pin' && method === 'POST') {
      const { user_id, pin } = body;
      if (!user_id || !pin) {
        return res.status(400).json({ error: 'user_id and pin required' });
      }
      const badPin = pinError(pin, 'super_admin');
      if (badPin) return res.status(400).json({ error: badPin });
      if (identity?.kind === 'jwt' && identity.user.id !== user_id) {
        return res.status(403).json({ error: 'You can only change your own PIN' });
      }
      const pinHash = hashPin(String(pin));
      const { error: dbError } = await supabaseAdmin.from('super_users').update({ pin_hash: pinHash }).eq('super_user_id', user_id);
      if (dbError) return res.status(400).json({ error: dbError.message });
      return res.json({ success: true });
    }

    // ---- Admin: change password (uses service_role, bypasses session checks) ----
    if (path[0] === 'admin' && path[1] === 'settings' && path[2] === 'change-password' && method === 'POST') {
      const { user_id, new_password } = body;
      if (!user_id || !new_password) {
        return res.status(400).json({ error: 'user_id and new_password required' });
      }
      if (identity?.kind !== 'jwt' || identity.user.id !== user_id) return res.status(403).json({ error: 'You can only change your own password' });
      if (String(new_password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
      const { error: authError } = await supabaseAdmin.auth.admin.updateUserById(user_id, {
        password: new_password,
      });
      if (authError) return res.status(400).json({ error: authError.message });
      return res.json({ success: true });
    }

    return res.status(404).json({ error: `Route not found: /api/${path.join('/')}` });
  } catch (err) {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    console.error('Server error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
