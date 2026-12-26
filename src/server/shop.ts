// Refunds, end-of-day cash-up, scale label settings, batches and stores.
import { getAdminClient, HttpError, type AuthEnv } from './apiAuth.js';
import { isManager, scopeStore, staffByPin, type Actor, type PinUser } from './access.js';
import { checkPlanLimit } from './platform.js';
import { ALLERGENS } from '../lib/allergens.js';
import { DEFAULT_LABEL, labelFormatProblem } from '../lib/scaleLabel.js';
import { cleanDesign, EMPTY_DESIGN, type ReceiptDesign } from '../lib/receiptDesign.js';
import { cleanLabels, cleanProductLabel, DEFAULT_LABELS, type ProductLabel } from '../lib/labelDesign.js';

const must = <T,>(r: { data: T; error: any }): T => { if (r.error) throw new HttpError(400, r.error.message); return r.data; };

/** The manager behind an action: the signed-in one, or whoever's PIN was typed. */
export async function managerFor(env: AuthEnv, req: any, actor: Actor, pin: unknown, what: string): Promise<{ id: string | null; name: string | null } | { ask: string }> {
  if (isManager(actor.role)) return { id: actor.role === 'super_admin' ? null : actor.uid, name: actor.name || (actor.role === 'super_admin' ? 'Performa BI' : null) };
  if (!pin) return { ask: `A manager PIN is needed to ${what}` };
  const m = await staffByPin(env, req, actor.schema, pin, actor.deviceId || undefined);
  if (!isManager(m.role)) return { ask: 'That PIN does not belong to a manager' };
  return { id: m.user_id, name: m.full_name };
}

const money = (v: unknown) => { const n = Number(v); if (v === '' || v == null || !Number.isFinite(n) || Math.abs(n) > 1_000_000) throw new HttpError(400, 'Enter a valid amount'); return Math.round(n * 100) / 100; };

export async function labelFormat(env: AuthEnv, schema: string) {
  const { data } = await getAdminClient(env, schema).from('system_settings').select('value').eq('key', 'scale_label').maybeSingle();
  return { ...DEFAULT_LABEL, ...(data?.value || {}) };
}

export async function receiptDesign(env: AuthEnv, schema: string, storeId: string): Promise<ReceiptDesign> {
  const { data } = await getAdminClient(env, schema).from('system_settings').select('value').eq('key', `receipt:${storeId}`).maybeSingle();
  return { ...EMPTY_DESIGN, ...(data?.value || {}) };
}

/** Ticket design, and each product's pack-label details. Kept with the company's other settings. */
export async function labelSettings(env: AuthEnv, schema: string) {
  const { data } = await getAdminClient(env, schema).from('system_settings').select('key, value').in('key', ['label_design', 'label_products']);
  const get = (k: string) => (data || []).find((s: any) => s.key === k)?.value;
  return { design: { ...DEFAULT_LABELS, ...(get('label_design') || {}) }, products: (get('label_products') || {}) as Record<string, ProductLabel> };
}

export async function handleShop(env: AuthEnv, req: any, res: any, actor: Actor, path: string[], method: string, body: any): Promise<boolean> {
  const route = path.join('/');
  const db = getAdminClient(env, actor.schema);
  const pub = getAdminClient(env, 'public');
  const done = (v: unknown) => { res.json(v); return true; };
  const who = async (): Promise<PinUser | null> => (body.pin ? await staffByPin(env, req, actor.schema, body.pin, actor.deviceId || undefined) : null);

  // ---------------- refunds ----------------
  if (route === 'sales/refund' && method === 'POST') {
    const m = await managerFor(env, req, actor, body.pin, 'refund a sale');
    if ('ask' in m) { res.status(403).json({ error: m.ask, need_manager_pin: true }); return true; }
    const { data, error } = await pub.rpc('refund_sale', { p_schema: actor.schema, p: {
      transaction_id: body.transaction_id, client_sale_id: body.client_sale_id, store_id: scopeStore(actor, body.store_id), staff_user_id: m.id, device_id: actor.deviceId,
      by_name: m.name, payment_method: body.payment_method, reason: body.reason, items: body.items,
    } });
    if (error) throw new HttpError(400, error.message);
    return done({ success: true, ...(data as object) });
  }
  // One sale with what is already refunded, found by its receipt number
  if (path[0] === 'sales' && path[1] === 'receipt' && path[2] && method === 'GET') {
    const code = path[2].toLowerCase().replace(/[^0-9a-f-]/g, '');
    if (code.length < 8) throw new HttpError(400, 'Type the 8 characters after "Receipt"');
    const short = code.slice(0, 8);
    const store = scopeStore(actor, req.query.store_id);
    const lo = `${short}-0000-0000-0000-000000000000`; const hi = `${short}-ffff-ffff-ffff-ffffffffffff`;
    let q = db.from('sales_transactions').select('*, sale_items!sale_items_transaction_id_fkey(*)').is('refund_of', null)
      .or(`and(client_sale_id.gte.${lo},client_sale_id.lte.${hi}),and(client_sale_id.is.null,transaction_id.gte.${lo},transaction_id.lte.${hi})`);
    if (store) q = q.eq('store_id', store);
    const rows = must(await q.limit(5)) as any[];
    const tx = rows.find((t) => t.transaction_id === code || t.client_sale_id === code) || rows[0];
    if (!tx) throw new HttpError(404, 'No sale with that receipt number in this store');
    const ids = tx.sale_items.map((i: any) => i.sale_item_id);
    const back = ids.length ? (must(await db.from('sale_items').select('refund_item_id, quantity').in('refund_item_id', ids)) as any[]) : [];
    for (const i of tx.sale_items) i.refunded = Math.round(back.filter((b) => b.refund_item_id === i.sale_item_id).reduce((s, b) => s - Number(b.quantity), 0) * 1000) / 1000;
    return done(tx);
  }

  // ---------------- cash-up ----------------
  if (path[0] === 'cash-ups') {
    const device = actor.via === 'device' ? actor.deviceId : null;
    if (!path[1] && method === 'GET') {
      if (!isManager(actor.role)) throw new HttpError(403, 'You do not have permission to do this');
      let q = db.from('cash_ups').select('*, stores(name)').order('closed_at', { ascending: false }).limit(500);
      if (req.query.store_id) q = q.eq('store_id', req.query.store_id);
      return done(must(await q));
    }
    const store = scopeStore(actor, body.store_id || req.query.store_id);
    if (!store) throw new HttpError(400, 'store_id required');
    if (path[1] === 'now' && method === 'GET') return done(must(await pub.rpc('cash_up_figures', { p_schema: actor.schema, p_store: store, p_device: device })));
    const by = await who();
    if (!by) throw new HttpError(400, 'Enter your PIN');
    if (path[1] === 'movement' && method === 'POST') {
      const amount = money(body.amount); const reason = String(body.reason || '').trim().slice(0, 200);
      if (!amount) throw new HttpError(400, 'Enter a valid amount');
      if (!reason) throw new HttpError(400, 'Say what the cash was for');
      return done(must(await db.from('cash_movements').insert({ store_id: store, device_id: device, amount, reason, by_user: by.user_id, by_name: by.full_name }).select().single()));
    }
    if (path[1] === 'close' && method === 'POST') {
      let till = 'Browser till';
      if (device) till = ((await pub.from('pos_devices').select('name').eq('device_id', device).maybeSingle()).data?.name as string) || till;
      const { data, error } = await pub.rpc('close_cash_up', { p_schema: actor.schema, p: {
        store_id: store, device_id: device, till_name: till, counted_cash: money(body.counted_cash), float_left: money(body.float_left ?? 0), float_start: money(body.float_start ?? 0),
        expected_cash: money(body.expected_cash), count: body.count && typeof body.count === 'object' ? body.count : {}, note: String(body.note || '').slice(0, 500), closed_by: by.user_id, closed_by_name: by.full_name,
      } });
      if (error) throw new HttpError(400, error.message);
      return done(data);
    }
  }

  // ---------------- shelf tickets and pack labels ----------------
  if (route === 'settings/labels' && method === 'GET') {
    const storeId = actor.storeId || String(req.query.store_id || '');
    const store = /^[0-9a-f-]{36}$/i.test(storeId) ? (await db.from('stores').select('name, address, postcode').eq('store_id', storeId).maybeSingle()).data : null;
    return done({ ...(await labelSettings(env, actor.schema)), store });
  }
  if (route === 'settings/labels' && method === 'PUT') {
    const value = cleanLabels(body);
    if ('error' in value) throw new HttpError(400, value.error);
    must(await db.from('system_settings').upsert({ key: 'label_design', value, updated_at: new Date().toISOString() }, { onConflict: 'key' }));
    return done(value);
  }
  if (route === 'settings/labels/product' && method === 'PUT') {
    const plu = (await db.from('plu').select('plu_id').eq('plu_id', String(body.plu_id || '')).maybeSingle()).data as any;
    if (!plu) throw new HttpError(404, 'Product not found');
    const { products } = await labelSettings(env, actor.schema);
    const value = cleanProductLabel(body);
    must(await db.from('system_settings').upsert({ key: 'label_products', value: { ...products, [plu.plu_id]: value }, updated_at: new Date().toISOString() }, { onConflict: 'key' }));
    return done(value);
  }

  // ---------------- receipt header and footer ----------------
  if (route === 'settings/receipt' && method === 'PUT') {
    const value = cleanDesign(body);
    if ('error' in value) throw new HttpError(400, value.error);
    const all = must(await db.from('stores').select('store_id')) as any[];
    const to = body.all_stores ? all : all.filter((s) => s.store_id === body.store_id);
    if (!to.length) throw new HttpError(404, 'Store not found');
    must(await db.from('system_settings').upsert(to.map((s) => ({ key: `receipt:${s.store_id}`, value, updated_at: new Date().toISOString() })), { onConflict: 'key' }));
    return done(value);
  }

  // ---------------- scale labels ----------------
  if (route === 'settings/scale-label') {
    if (method === 'GET') return done(await labelFormat(env, actor.schema));
    if (method === 'PUT') {
      const v = { enabled: !!body.enabled, pattern: String(body.pattern || '').toUpperCase().trim(), value: body.value === 'weight' ? 'weight' : 'price' } as const;
      const bad = labelFormatProblem(v.pattern);
      if (bad) throw new HttpError(400, bad);
      must(await db.from('system_settings').upsert({ key: 'scale_label', value: v, updated_at: new Date().toISOString() }, { onConflict: 'key' }));
      return done(v);
    }
  }

  // ---------------- product import (from a spreadsheet saved as CSV) ----------------
  if (route === 'plu/import' && method === 'POST') {
    const rows: any[] = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length || rows.length > 500) throw new HttpError(400, 'Send between 1 and 500 products at a time');
    const cats = new Map((must(await db.from('plu_categories').select('category_id, name')) as any[]).map((c) => [String(c.name).toLowerCase(), c.category_id]));
    const problems: Array<{ row: number; error: string }> = []; const good: any[] = []; const seen = new Set<string>();
    const yes = (v: unknown) => /^(y|yes|true|1|kg)$/i.test(String(v ?? '').trim());
    for (const [i, r] of rows.entries()) {
      const row = Number(r.row) || i + 1; const bad = (error: string) => problems.push({ row, error });
      const plu_number = String(r.plu_number ?? '').trim(); const name = String(r.name ?? '').trim();
      const price = Number(String(r.price ?? '').replace(/[£,\s]/g, ''));
      if (!plu_number || !name) { bad('Number and name are required'); continue; }
      if (seen.has(plu_number)) { bad(`Number ${plu_number} is in the file twice`); continue; }
      if (r.price === '' || r.price == null || !Number.isFinite(price) || price < 0) { bad(`${name}: the price is not a number`); continue; }
      const v = String(r.vat ?? '').toLowerCase().trim();
      const vat_class = /^(standard|20%?|s)$/.test(v) ? 'standard' : /^(|zero|zero[- _]rated|0%?|z)$/.test(v) ? 'zero_rated' : /^(exempt|none|e)$/.test(v) ? 'exempt' : null;
      if (!vat_class) { bad(`${name}: VAT must be standard, zero or exempt`); continue; }
      const allergens = String(r.allergens ?? '').split(/[;,|]/).map((x) => x.trim().toLowerCase()).filter(Boolean);
      const unknown = allergens.find((x) => !ALLERGENS.includes(x as any));
      if (unknown) { bad(`${name}: "${unknown}" is not one of the 14 allergens`); continue; }
      seen.add(plu_number);
      good.push({ category: String(r.category ?? '').trim(), v: { plu_number, name, headoffice_price: Math.round(price * 100) / 100, vat_class, uses_scale: yes(r.by_weight), ean: String(r.barcode ?? '').trim() || null, allergens } });
    }
    if (body.check) return done({ ok: good.length, problems });
    const missing = [...new Map(good.filter((g) => g.category && !cats.has(g.category.toLowerCase())).map((g) => [g.category.toLowerCase(), g.category])).values()];
    if (missing.length) for (const c of must(await db.from('plu_categories').insert(missing.map((name) => ({ name }))).select()) as any[]) cats.set(String(c.name).toLowerCase(), c.category_id);
    const old = new Map<string, string>();
    for (let i = 0; i < good.length; i += 100) for (const p of must(await db.from('plu').select('plu_id, plu_number').in('plu_number', good.slice(i, i + 100).map((g) => g.v.plu_number))) as any[]) old.set(p.plu_number, p.plu_id);
    let added = 0; let updated = 0;
    const fresh = good.filter((g) => !old.has(g.v.plu_number)).map((g) => ({ ...g.v, category_id: cats.get(g.category.toLowerCase()) ?? null }));
    if (fresh.length) { must(await db.from('plu').insert(fresh)); added = fresh.length; }
    const changed = good.filter((g) => old.has(g.v.plu_number)).map((g) => ({ plu_id: old.get(g.v.plu_number), ...g.v, category_id: cats.get(g.category.toLowerCase()) ?? null }));
    if (changed.length) { must(await db.from('plu').upsert(changed, { onConflict: 'plu_id' })); updated = changed.length; }
    await db.from('logbook').insert({ entity: 'PLU', entity_label: 'Import', field: 'products', old_value: '', new_value: `${added} added, ${updated} updated`, username: actor.name || 'system', action: 'create' });
    return done({ added, updated, problems });
  }

  // ---------------- batches ----------------
  if (path[0] === 'batches') {
    if (!path[1] && method === 'GET') {
      let q = db.from('batches').select('*, stores(name), suppliers(name), purchase_orders(po_number), plu(plu_number, name, uses_scale)').order('use_by', { ascending: true, nullsFirst: false }).order('received_at', { ascending: false }).limit(1000);
      const store = scopeStore(actor, req.query.store_id);
      if (store) q = q.eq('store_id', store);
      if (req.query.status) q = q.eq('status', req.query.status);
      return done(must(await q));
    }
    if (!path[1] && method === 'POST') {
      const qty = Number(body.quantity); const code = String(body.batch_code || '').trim().slice(0, 80);
      if (!code || !(qty > 0) || !body.store_id || !body.plu_id) throw new HttpError(400, 'Store, product, batch number and quantity are required');
      return done(must(await db.from('batches').insert({ store_id: body.store_id, plu_id: body.plu_id, supplier_id: body.supplier_id || null, batch_code: code, use_by: body.use_by || null, quantity: qty, note: body.note || null, created_by: actor.name }).select().single()));
    }
    const { data: batch } = await db.from('batches').select('*, plu(name)').eq('batch_id', path[1]).maybeSingle();
    if (!batch) throw new HttpError(404, 'Batch not found');
    if (path[1] && !path[2] && method === 'PUT') {
      if (!['open', 'finished', 'withdrawn'].includes(body.status)) throw new HttpError(400, 'Unknown status');
      const note = body.note !== undefined ? String(body.note).slice(0, 500) : batch.note;
      must(await db.from('batches').update({ status: body.status, note, closed_at: body.status === 'open' ? null : new Date().toISOString() }).eq('batch_id', path[1]));
      await db.from('logbook').insert({ entity: 'Batch', entity_label: `${(batch as any).plu?.name}, ${batch.batch_code}`, field: 'status', old_value: batch.status, new_value: `${body.status}${body.note ? `: ${note}` : ''}`, username: actor.name || 'system' });
      return done({ success: true });
    }
    // Recall help: sales of this product in this store while the batch was on sale
    if (path[2] === 'trace' && method === 'GET') {
      const until = batch.closed_at || new Date().toISOString();
      const rows: any[] = [];
      for (let from = 0; ; from += 1000) {
        const page = must(await db.from('sale_items').select('sale_item_id, quantity, sales_transactions!sale_items_transaction_id_fkey!inner(transaction_id, client_sale_id, created_at, status, store_id, refund_of, loyalty_cards(customer_name, phone, email))')
          .eq('plu_id', batch.plu_id).eq('sales_transactions.store_id', batch.store_id).neq('sales_transactions.status', 'void').is('sales_transactions.refund_of', null)
          .gte('sales_transactions.created_at', batch.received_at).lte('sales_transactions.created_at', until).order('sale_item_id').range(from, from + 999)) as any[];
        rows.push(...page);
        if (page.length < 1000) break;
      }
      const customers = new Map<string, any>();
      for (const r of rows) { const c = r.sales_transactions.loyalty_cards; if (c) customers.set(`${c.customer_name}|${c.phone}`, c); }
      return done({ sales: rows.length, quantity: Math.round(rows.reduce((s, r) => s + Number(r.quantity), 0) * 1000) / 1000, from: batch.received_at, until, customers: [...customers.values()] });
    }
  }

  // ---------------- stores, stock and plan ----------------
  if (route === 'company/plan' && method === 'GET') {
    const { planOf } = await import('./platform.js');
    const p = await planOf(env, actor.schema);
    return done({ name: p?.plan?.name ?? null, status: p?.status ?? null, trial_ends: p?.status === 'trial' ? p.ends_at ?? null : null });
  }
  if (route === 'company/inventory' && method === 'GET') {
    const out: any[] = [];
    for (let from = 0; ; from += 1000) {
      const page = must(await db.from('inventory').select('*, stores(name), plu(plu_id, plu_number, name, plu_categories(name))').order('product_id').range(from, from + 999)) as any[];
      out.push(...page);
      if (page.length < 1000) return done(out);
    }
  }
  if (path[0] === 'company' && path[1] === 'stores') {
    if (!path[2] && method === 'GET') return done(must(await db.from('stores').select('*').order('store_number', { ascending: true })));
    const fields: any = {};
    for (const k of ['name', 'address', 'postcode', 'vat_number']) if (body[k] !== undefined) fields[k] = String(body[k] ?? '').trim();
    if (body.is_active !== undefined) fields.is_active = !!body.is_active;
    if (!path[2] && method === 'POST') {
      if (!fields.name || !fields.address || !fields.postcode) throw new HttpError(400, 'Name, address and postcode are required');
      await checkPlanLimit(env, actor.schema, 'stores');
      const nums = (must(await db.from('stores').select('store_number')) as any[]).map((s) => parseInt(s.store_number || '', 10)).filter((n) => !Number.isNaN(n));
      const store_number = String(Math.max(0, ...nums) + 1).padStart(3, '0');
      return done(must(await db.from('stores').insert({ vat_number: '', ...fields, store_number, created_by: actor.role === 'super_admin' ? null : actor.uid }).select().single()));
    }
    const { data: old } = await db.from('stores').select('is_active').eq('store_id', path[2]).maybeSingle();
    if (!old) throw new HttpError(404, 'Store not found');
    if (method === 'PUT') {
      if (fields.is_active && !old.is_active) await checkPlanLimit(env, actor.schema, 'stores');
      must(await db.from('stores').update(fields).eq('store_id', path[2]));
      return done({ success: true });
    }
    if (method === 'DELETE') {
      // Deleting a store would delete its sales with it
      const { count } = await db.from('sales_transactions').select('*', { count: 'exact', head: true }).eq('store_id', path[2]);
      if (count) throw new HttpError(400, 'This store has sales, so it cannot be deleted. Make it inactive instead.');
      must(await db.from('stores').delete().eq('store_id', path[2]));
      return done({ success: true });
    }
  }
  return false;
}
