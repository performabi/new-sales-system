// Purchase orders: what to order, and editing a draft before it is sent.
import { getAdminClient, HttpError, type AuthEnv } from './apiAuth.js';
import type { Actor } from './access.js';
import { DELIVERY_DAYS, SALES_DAYS, reorder } from '../lib/reorder.js';
import { round2, round3 } from '../lib/math.js';

const DAY = 86_400_000;
const OPEN_ORDER_DAYS = 28; // older drafts and unfinished orders are taken as never coming
export const PO_SELECT = '*, suppliers(name), stores(name, address, postcode, vat_number, store_number), purchase_order_items(*, plu(name, plu_number))';

async function all(build: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }>): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new HttpError(400, error.message);
    out.push(...(data || []));
    if (!data || data.length < 1000) return out;
  }
}

/** What a store sold of each product in the 4 weeks before `until`, and how many days that covers. */
async function soldBefore(db: any, storeId: string, until: Date) {
  const rows = await all((a, b) => db.from('sale_items')
    .select('plu_id, quantity, sales_transactions!sale_items_transaction_id_fkey!inner(store_id, created_at, status)')
    .eq('sales_transactions.store_id', storeId).neq('sales_transactions.status', 'void')
    .gte('sales_transactions.created_at', new Date(until.getTime() - SALES_DAYS * DAY).toISOString())
    .lte('sales_transactions.created_at', until.toISOString())
    .order('sale_item_id').range(a, b));
  const sold = new Map<string, number>(); let first = until.getTime();
  for (const r of rows) {
    sold.set(r.plu_id, (sold.get(r.plu_id) ?? 0) + Number(r.quantity)); // refunds are negative
    first = Math.min(first, Date.parse(r.sales_transactions.created_at));
  }
  // A new shop with little history is not averaged over weeks it was not selling
  return { sold, days: Math.min(SALES_DAYS, Math.max(7, Math.ceil((until.getTime() - first) / DAY))) };
}

async function stockOf(db: any, storeId: string) {
  const stock = new Map<string, number>();
  for (const r of await all((a, b) => db.from('inventory').select('plu_id, stock_quantity').eq('store_id', storeId).order('product_id').range(a, b))) {
    if (r.plu_id) stock.set(r.plu_id, (stock.get(r.plu_id) ?? 0) + Number(r.stock_quantity || 0));
  }
  return stock;
}

async function suggestions(db: any, storeId: string) {
  const now = new Date();
  const { data: store } = await db.from('stores').select('name').eq('store_id', storeId).maybeSingle();
  if (!store) throw new HttpError(404, 'Store not found');
  const links = await all((a, b) => db.from('supplier_products').select('*, plu(plu_number, name), suppliers!inner(name)').order('supplier_product_id').range(a, b));
  const [{ sold, days }, stock, open, received] = await Promise.all([
    soldBefore(db, storeId, now),
    stockOf(db, storeId),
    all((a, b) => db.from('purchase_order_items').select('plu_id, quantity_ordered, quantity_received, purchase_orders!inner(store_id, status, created_at)')
      .eq('purchase_orders.store_id', storeId).in('purchase_orders.status', ['draft', 'ordered', 'partially_received'])
      .gte('purchase_orders.created_at', new Date(now.getTime() - OPEN_ORDER_DAYS * DAY).toISOString()).order('po_item_id').range(a, b)),
    all((a, b) => db.from('purchase_order_items').select('plu_id, quantity_received, purchase_orders!inner(store_id, status, delivered_date, received_at)')
      .eq('purchase_orders.store_id', storeId).in('purchase_orders.status', ['received', 'partially_received']).gt('quantity_received', 0).order('po_item_id').range(a, b)),
  ]);
  const onOrder = new Map<string, number>();
  for (const r of open) onOrder.set(r.plu_id, (onOrder.get(r.plu_id) ?? 0) + Math.max(0, Number(r.quantity_ordered) - Number(r.quantity_received || 0)));
  const since = new Date(now.getTime() - DELIVERY_DAYS * DAY).toISOString().slice(0, 10);
  const deliveries = new Map<string, Array<{ day: string; qty: number }>>();
  for (const r of received) {
    const day = String(r.purchase_orders.delivered_date || r.purchase_orders.received_at || '').slice(0, 10);
    if (day >= since) deliveries.set(r.plu_id, [...(deliveries.get(r.plu_id) ?? []), { day, qty: Number(r.quantity_received) }]);
  }

  const groups = new Map<string, any>();
  for (const sp of links) {
    if (!sp.plu || !sp.suppliers) continue;
    const got = deliveries.get(sp.plu_id) ?? [];
    const r = reorder({ sold: sold.get(sp.plu_id) ?? 0, soldDays: days, inStock: stock.get(sp.plu_id) ?? 0, onOrder: onOrder.get(sp.plu_id) ?? 0, leadDays: sp.lead_time_days, deliveryDates: got.map((g) => g.day) });
    const item = {
      plu_id: sp.plu_id, plu_number: sp.plu.plu_number, plu_name: sp.plu.name, supplier_sku: sp.supplier_sku ?? undefined, cost_price: Number(sp.cost_price),
      sold_qty: round3(sold.get(sp.plu_id) ?? 0), sold_days: days, avg_daily_sales: r.avgDaily,
      every_days: r.everyDays, deliveries: r.deliveries, usual_qty: r.deliveries ? round2(got.reduce((t, g) => t + g.qty, 0) / r.deliveries) : 0,
      lead_time_days: sp.lead_time_days, in_stock: round3(stock.get(sp.plu_id) ?? 0), on_order: round3(onOrder.get(sp.plu_id) ?? 0),
      days_left: r.daysLeft, suggested_qty: sp.is_preferred ? r.suggested : 0, // only the preferred supplier is suggested
    };
    const g = groups.get(sp.supplier_id) ?? { supplier_id: sp.supplier_id, supplier_name: sp.suppliers.name, store_id: storeId, store_name: store.name, items: [], others: [] };
    (item.suggested_qty > 0 ? g.items : g.others).push(item);
    groups.set(sp.supplier_id, g);
  }
  const byUrgency = (a: any, b: any) => (a.days_left ?? 9999) - (b.days_left ?? 9999) || a.plu_name.localeCompare(b.plu_name);
  return [...groups.values()].map((g) => ({
    ...g, items: g.items.sort(byUrgency), others: g.others.sort((a: any, b: any) => a.plu_name.localeCompare(b.plu_name)),
    total_suggested_cost: round2(g.items.reduce((t: number, i: any) => t + i.cost_price * i.suggested_qty, 0)),
  })).sort((a, b) => b.items.length - a.items.length);
}

/** One order with what sold and what is in stock, for the screen only. */
async function details(db: any, poId: string) {
  const { data: po } = await db.from('purchase_orders').select(PO_SELECT).eq('po_id', poId).maybeSingle();
  if (!po) throw new HttpError(404, 'Order not found');
  const [{ sold, days }, stock, links] = await Promise.all([
    soldBefore(db, po.store_id, po.status === 'draft' ? new Date() : new Date(po.created_at)),
    stockOf(db, po.store_id),
    all((a, b) => db.from('supplier_products').select('plu_id, cost_price, plu(plu_number, name)').eq('supplier_id', po.supplier_id).order('supplier_product_id').range(a, b)),
  ]);
  const facts = (id: string) => ({ sold_qty: round3(sold.get(id) ?? 0), sold_days: days, in_stock: round3(stock.get(id) ?? 0) });
  return {
    po,
    lines: (po.purchase_order_items || []).map((l: any) => ({ plu_id: l.plu_id, plu_number: l.plu?.plu_number, plu_name: l.plu?.name, quantity_ordered: Number(l.quantity_ordered), cost_price: Number(l.cost_price_at_order), ...facts(l.plu_id) })),
    products: links.filter((x) => x.plu).map((x) => ({ plu_id: x.plu_id, plu_number: x.plu.plu_number, plu_name: x.plu.name, cost_price: Number(x.cost_price), ...facts(x.plu_id) })),
  };
}

/** Replaces the lines of a draft. An order with no lines left is deleted. */
async function saveLines(db: any, actor: Actor, poId: string, items: unknown) {
  if (!Array.isArray(items) || items.length > 500) throw new HttpError(400, 'Send the lines of the order');
  const want = new Map<string, { quantity: number; cost: number }>();
  for (const i of items as any[]) {
    const quantity = round3(Number(i?.quantity_ordered)); const cost = round2(Number(i?.cost_price_at_order));
    if (!(quantity > 0) || quantity > 100_000) throw new HttpError(400, 'Each line needs a quantity above 0. Remove the line instead.');
    if (!(cost >= 0) || cost > 1_000_000) throw new HttpError(400, 'Check the unit costs');
    if (want.has(i.plu_id)) throw new HttpError(400, 'A product is on the order twice');
    want.set(String(i.plu_id), { quantity, cost });
  }
  const { data: po } = await db.from('purchase_orders').select('po_id, po_number, status, purchase_order_items(po_item_id, plu_id)').eq('po_id', poId).maybeSingle();
  if (!po) throw new HttpError(404, 'Order not found');
  if (po.status !== 'draft') throw new HttpError(409, 'This order has been locked and cannot be changed');
  const check = <T,>(r: { data: T; error: any }) => { if (r.error) throw new HttpError(400, r.error.message); return r.data; };
  const log = async (text: string) => { await db.from('logbook').insert({ entity: 'Purchase Order', entity_label: po.po_number, field: 'lines', old_value: '', new_value: text, username: actor.name || 'head office' }); };

  if (!want.size) {
    check(await db.from('purchase_order_items').delete().eq('po_id', poId));
    check(await db.from('purchase_orders').delete().eq('po_id', poId).eq('status', 'draft'));
    await log('Draft deleted');
    return { success: true, deleted: true };
  }
  const have = new Map<string, string>((po.purchase_order_items || []).map((l: any) => [l.plu_id, l.po_item_id]));
  // New lines first, so a mistake there leaves the order as it was
  const added = [...want].filter(([id]) => !have.has(id)).map(([plu_id, v]) => ({ po_id: poId, plu_id, quantity_ordered: v.quantity, cost_price_at_order: v.cost }));
  if (added.length) check(await db.from('purchase_order_items').insert(added));
  for (const [plu_id, po_item_id] of have) {
    const v = want.get(plu_id);
    if (v) check(await db.from('purchase_order_items').update({ quantity_ordered: v.quantity, cost_price_at_order: v.cost }).eq('po_item_id', po_item_id));
    else check(await db.from('purchase_order_items').delete().eq('po_item_id', po_item_id));
  }
  const total_cost = round2([...want.values()].reduce((t, v) => t + v.quantity * v.cost, 0));
  check(await db.from('purchase_orders').update({ total_cost }).eq('po_id', poId));
  await log(`Draft changed: ${want.size} lines`);
  return { success: true, total_cost };
}

export async function handleOrders(env: AuthEnv, res: any, actor: Actor, path: string[], method: string, body: any): Promise<boolean> {
  if (path[0] !== 'purchase-orders') return false;
  const db = getAdminClient(env, actor.schema);
  const done = (v: unknown) => { res.json(v); return true; };
  if (path[1] === 'suggestions' && method === 'POST') {
    if (!body.store_id) throw new HttpError(400, 'store_id is required');
    return done({ suggestions: await suggestions(db, String(body.store_id)) });
  }
  if (path[2] === 'details' && method === 'GET') return done(await details(db, path[1]));
  if (path[2] === 'lines' && method === 'PUT') return done(await saveLines(db, actor, path[1], body.items));
  return false;
}
