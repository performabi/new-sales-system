// Dashboard figures by store, top products, and the basket (ticket by ticket) report.
import { getAdminClient, HttpError, type AuthEnv } from './apiAuth.js';
import type { Actor } from './access.js';
import { BUSINESS_TZ, dayStart, dayEnd, isDay, localDateTime } from './dates.js';
import { round2, round3 } from '../lib/math.js';

const TOP = 25;
const uuid = (v: unknown) => (/^[0-9a-f-]{36}$/i.test(String(v || '')) ? String(v) : null);

export async function handleInsights(env: AuthEnv, req: any, res: any, actor: Actor, path: string[], method: string): Promise<boolean> {
  if (method !== 'GET') return false;
  const route = path.join('/');
  if (!['dashboard/stores', 'reports/basket-details', 'reports/top-items-qty', 'reports/top-items-value'].includes(route)) return false;

  const q = req.query as Record<string, string>;
  const fromDay = q.date_from || q.start_date; const toDay = q.date_to || q.end_date;
  const from = isDay(fromDay) ? dayStart(fromDay) : null; const to = isDay(toDay) ? dayEnd(toDay) : null;
  const store = actor.storeId || uuid(q.store_id);
  const db = getAdminClient(env, actor.schema);
  const rpc = async (name: string, args: Record<string, unknown>): Promise<any> => {
    const { data, error } = await getAdminClient(env, 'public').rpc(name, { p_schema: actor.schema, p_from: from, p_to: to, ...args });
    if (error) throw new HttpError(400, error.message);
    return data;
  };
  const top = (rows: any[], by: 'quantity' | 'revenue') => rows
    .filter((r) => Number(r[by]) > 0).sort((a, b) => Number(b[by]) - Number(a[by]) || String(a.plu_name).localeCompare(String(b.plu_name))).slice(0, TOP)
    .map((r, i) => ({ rank: i + 1, plu_number: r.plu_number, plu_name: r.plu_name, quantity: round3(Number(r.quantity)), revenue: round2(Number(r.revenue)), transactions: r.transactions }));

  if (route === 'reports/top-items-qty' || route === 'reports/top-items-value') {
    const rows = await rpc('sales_by_product', { p_store: store });
    res.json({ data: top(rows, route.endsWith('qty') ? 'quantity' : 'revenue'), columns: ['rank', 'plu_number', 'plu_name', 'quantity', 'revenue', 'transactions'] });
    return true;
  }

  if (route === 'dashboard/stores') {
    let list = db.from('stores').select('store_id, name, is_active').order('name');
    if (store) list = list.eq('store_id', store);
    const { data: stores, error } = await list;
    if (error) throw new HttpError(400, error.message);
    const [all, ...each] = await Promise.all([
      rpc('sales_by_product', { p_store: store }),
      ...(stores || []).map(async (s: any) => {
        const [totals, cost, products] = await Promise.all([
          rpc('sales_totals', { p_store: s.store_id, p_method: null, p_tz: BUSINESS_TZ }),
          rpc('cost_of_goods', { p_store: s.store_id }),
          rpc('sales_by_product', { p_store: s.store_id }),
        ]);
        const sales = round2(Number(totals.total)); const cogs = round2(cost.reduce((t: number, r: any) => t + Number(r.cogs), 0));
        return {
          store_id: s.store_id, name: s.name, active: s.is_active, sales, cogs, profit: round2(sales - cogs), count: Number(totals.count),
          average: totals.count ? round2((Number(totals.total) + Number(totals.refunds)) / totals.count) : 0,
          quantity: round3(products.reduce((t: number, r: any) => t + Number(r.quantity), 0)),
          without_cost: round3(cost.reduce((t: number, r: any) => t + Number(r.quantity_without_cost), 0)),
        };
      }),
    ]);
    res.json({ stores: (each as any[]).filter((s) => s.active || s.count || s.sales), top_quantity: top(all, 'quantity'), top_value: top(all, 'revenue') });
    return true;
  }

  // Basket details: one row for every line of every ticket, newest ticket first
  const tickets: any[] = [];
  for (let at = 0; ; at += 1000) {
    let page = db.from('sales_transactions')
      .select('transaction_id, client_sale_id, created_at, total_amount, discount_amount, payment_method, refund_of, stores(name), users(full_name), loyalty_cards(customer_name), sale_items(sale_item_id, plu_name, quantity, unit_price, total_price, plu(plu_number))')
      .neq('status', 'void').order('created_at', { ascending: false }).order('transaction_id').range(at, at + 999);
    if (store) page = page.eq('store_id', store);
    if (from) page = page.gte('created_at', from);
    if (to) page = page.lte('created_at', to);
    const { data, error } = await page;
    if (error) throw new HttpError(400, error.message);
    tickets.push(...(data || []));
    if ((data || []).length < 1000) break;
    if (tickets.length >= 20_000) throw new HttpError(400, 'That is more than 20,000 tickets. Choose a shorter period or one store.');
  }
  const sales = tickets.filter((t) => !t.refund_of);
  const rows = tickets.flatMap((t) => (t.sale_items || []).map((i: any) => ({
    date: localDateTime(t.created_at).slice(0, 16),
    ticket: String(t.client_sale_id || t.transaction_id).slice(0, 8).toUpperCase(), // the number printed on the receipt
    store: t.stores?.name || '—', served_by: t.users?.full_name || '—', customer: t.loyalty_cards?.customer_name || '—',
    payment: `${t.refund_of ? 'Refund, ' : ''}${t.payment_method === 'bank_transfer' ? 'transfer' : t.payment_method}`,
    plu_number: i.plu?.plu_number || '—', item: i.plu_name, quantity: Number(i.quantity), unit_price: Number(i.unit_price), line_total: Number(i.total_price),
    discount: Number(t.discount_amount || 0), ticket_total: Number(t.total_amount),
  })));
  res.json({
    data: rows,
    columns: ['date', 'ticket', 'store', 'item', 'quantity', 'unit_price', 'line_total', 'ticket_total', 'payment', 'served_by', 'customer', 'plu_number', 'discount'],
    summary: { tickets: sales.length, lines: rows.length, average_basket: sales.length ? round2(sales.reduce((s, t) => s + Number(t.total_amount), 0) / sales.length) : 0 },
  });
  return true;
}
