// The till's brain. The screens call /api/... exactly as in a browser; those calls
// land here. Sales are saved on this computer first and sent to head office after.
import crypto from 'node:crypto';
import { basketTotals, qtyPriceTotal, round2, round3 } from '../../src/lib/math';
import type { DeviceConfig } from '../../src/devices/interfaces';
import type { TillStatus } from '../../src/devices/desktop';
import type { LabelFormat } from '../../src/lib/scaleLabel';
import { pinMatches } from './pin';
import { isNewer, type Release } from './update';
import type { Row, Store } from './store';

export const SAFETY_SYNC_MS = 30 * 60_000; // always, even if nothing seems to be waiting
const RETRY_MS = 30_000; // while something is waiting or the internet is down
const REFRESH_MS = 5 * 60_000; // prices, staff and settings
const KEEP_DAYS = 30;

interface User { user_id: string; username: string; full_name: string; role: string; pin_hash: string }
interface Bundle {
  fetched_at: string;
  tenant: { name: string; slug: string; schema: string };
  store: { store_id: string; name: string; address: string; postcode: string; vat_number: string; store_number: string | null };
  plu: any[]; categories: any[]; users: User[]; cards: any[];
  scheduled: Array<{ id: string; plu_id: string; payload: Record<string, unknown>; scheduled_at: string }>;
  devices: DeviceConfig; currency: any; cashback_percent: number;
  label?: LabelFormat; update?: Release | null; labels?: { design: unknown; products: Record<string, unknown> };
}
interface Device { token: string; device_id: string; name: string; server: string; owner: string }
interface Sale { payload: any; receipt: any }

export interface ApiRequest { method: string; path: string; query: Record<string, string>; headers: Record<string, string | undefined>; body: any }
export interface ApiReply { status: number; body: unknown }

class Refuse extends Error { status: number; extra: object; constructor(status: number, message: string, extra: object = {}) { super(message); this.status = status; this.extra = extra; } }
class Offline extends Error {}
class Revoked extends Error {}

export function checkServer(address: string): string {
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(address) ? address : `https://${address}`); } catch { throw new Refuse(400, 'That head office address is not valid'); }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !local) throw new Refuse(400, 'The head office address must start with https://');
  return u.origin;
}

export interface EngineOptions {
  store: Store; version: string; defaultServer: string;
  fetch?: typeof fetch; now?: () => Date;
  onStatus?: (s: TillStatus) => void; onDevices?: (d: DeviceConfig) => void;
}

export class Engine {
  private store: Store;
  private opt: EngineOptions;
  private fetch: typeof fetch;
  private now: () => Date;
  private device: Device | null;
  private bundle: Bundle | null;
  private sessions = new Map<string, User>();
  private online = false;
  private revoked = false;
  private running: Promise<void> | null = null;
  private soon: NodeJS.Timeout | null = null;
  private timers: NodeJS.Timeout[] = [];

  constructor(opt: EngineOptions) {
    this.opt = opt; this.store = opt.store;
    this.fetch = opt.fetch ?? fetch; this.now = opt.now ?? (() => new Date());
    this.device = this.store.get<Device>('device');
    this.bundle = this.store.get<Bundle>('bundle');
    this.revoked = this.store.get<boolean>('revoked') ?? false;
  }

  start() {
    void this.sync(true);
    this.timers.push(setInterval(() => void this.sync(true), SAFETY_SYNC_MS));
    this.timers.push(setInterval(() => { if (!this.online || this.waiting()) void this.sync(); }, RETRY_MS));
    this.timers.push(setInterval(() => void this.sync(true), REFRESH_MS));
    this.store.prune(new Date(this.now().getTime() - KEEP_DAYS * 86_400_000).toISOString());
  }

  stop() { this.timers.forEach(clearInterval); if (this.soon) clearTimeout(this.soon); }

  deviceConfig(): DeviceConfig | null { return this.bundle?.devices ?? null; }
  /** A newer version published by head office, or null. */
  release(): Release | null { const u = this.bundle?.update; return u && isNewer(u.version, this.opt.version) ? u : null; }
  private owner() { return this.device?.owner ?? ''; }
  private waiting() { return this.store.counts(this.owner()).pending > 0; }

  status(): TillStatus {
    const c = this.store.counts(this.owner());
    return {
      paired: !!this.device, revoked: this.revoked, online: this.online, syncing: !!this.running, ...c,
      last_sync: this.store.get('last_sync'), data_from: this.bundle?.fetched_at ?? null,
      till_name: this.device?.name ?? null, store_name: this.bundle?.store.name ?? null,
      server: this.device?.server ?? this.opt.defaultServer, version: this.opt.version, update: this.release()?.version ?? null,
    };
  }
  private changed() { this.opt.onStatus?.(this.status()); }

  problems() {
    return this.store.problems<Sale>(this.owner()).map((r) => ({
      id: r.id, at: r.at, total: Number(r.body.receipt.total_amount), error: r.error || 'Taken before this till was moved to another store',
    }));
  }

  // ---------------- talking to head office ----------------

  private async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}, timeout = 10_000): Promise<{ status: number; body: any }> {
    if (!this.device) throw new Refuse(400, 'This till is not set up yet');
    let res: Response;
    try {
      res = await this.fetch(`${this.device.server}/api/${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: { 'Content-Type': 'application/json', 'X-Device-Token': this.device.token, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch { this.setOnline(false); throw new Offline(); }
    // A café-style login page or a broken proxy is not head office
    if (!/json/.test(res.headers.get('content-type') || '')) { this.setOnline(false); throw new Offline(); }
    const json = await res.json().catch(() => null);
    if (res.status === 401 && json?.error === 'TILL_REVOKED') {
      this.revoked = true; this.store.set('revoked', true); this.sessions.clear(); this.changed();
      throw new Revoked();
    }
    this.setOnline(true);
    return { status: res.status, body: json };
  }
  private setOnline(v: boolean) { if (this.online !== v) { this.online = v; this.changed(); } }

  async pair(address: string, code: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const server = checkServer(address);
      let res: Response;
      try {
        res = await this.fetch(`${server}/api/tills/activate`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, app_version: this.opt.version }) });
      } catch { return { ok: false, error: 'Could not reach head office. Check the internet and the address.' }; }
      const j: any = await res.json().catch(() => null);
      if (!res.ok) return { ok: false, error: j?.error || 'Head office did not accept the code' };
      this.device = { token: j.device_token, device_id: j.device_id, name: j.name, server, owner: '' };
      this.store.set('device', this.device);
      this.revoked = false; this.store.set('revoked', null);
      try { await this.refresh(); } catch { /* retried by the timer */ }
      this.changed();
      void this.sync();
      return this.bundle ? { ok: true } : { ok: false, error: 'The till is linked, but products have not downloaded yet. Keep it online and restart the app.' };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  }

  private async refresh() {
    const r = await this.call('GET', 'tills/bundle', undefined, {}, 60_000);
    if (r.status !== 200 || !r.body?.store) return;
    this.bundle = r.body as Bundle;
    this.store.set('bundle', this.bundle);
    const owner = `${this.bundle.tenant.schema}/${this.bundle.store.store_id}`;
    if (this.device && this.device.owner !== owner) { this.device.owner = owner; this.store.set('device', this.device); }
    // Someone who has left loses their open session too
    for (const [k, u] of this.sessions) if (!this.bundle.users.some((x) => x.user_id === u.user_id)) this.sessions.delete(k);
    this.opt.onDevices?.(this.bundle.devices);
    this.changed();
  }

  /** Sends everything waiting, then fetches fresh prices. Only one runs at a time. */
  sync(refresh = false): Promise<void> {
    if (!this.device || this.revoked) return Promise.resolve();
    if (this.running) return this.running;
    this.running = this.runSync(refresh).catch((e) => {
      if (!(e instanceof Offline) && !(e instanceof Revoked)) console.error('Sync:', e);
    }).finally(() => { this.running = null; this.changed(); });
    this.changed();
    return this.running;
  }

  private async runSync(refresh: boolean) {
    if (!this.device!.owner) await this.refresh();
    const skip: string[] = [];
    let size = 50;
    for (;;) {
      const sales = this.store.pending<Sale>('sales', this.owner(), size, skip);
      const clock = this.store.pending<any>('clock', this.owner(), size, skip);
      if (!sales.length && !clock.length) break;
      const left = this.store.counts(this.owner()).pending - sales.length - clock.length;
      const r = await this.call('POST', 'tills/sync', { sales: sales.map((s) => s.body.payload), clock: clock.map((c) => c.body), pending_after: left, problems: this.store.counts(this.owner()).problems, app_version: this.opt.version }, {}, 60_000);
      if (r.status !== 200) {
        // One bad record must not hold up the rest: go one at a time and step over it
        if (size > 1) { size = 1; continue; }
        skip.push(...sales.map((s) => s.id), ...clock.map((c) => c.id));
        continue;
      }
      const done = (q: 'sales' | 'clock', rows: Row<any>[], verdicts: any[]) => {
        for (const row of rows) {
          const v = verdicts?.find((x) => x.id === row.id);
          if (v?.status === 'ok') this.store.mark(q, row.id, 'sent');
          else if (v?.status === 'rejected') this.store.mark(q, row.id, 'rejected', v.error || 'Refused');
          else skip.push(row.id); // tried again next time
        }
      };
      done('sales', sales, r.body.sales);
      done('clock', clock, r.body.clock);
      this.store.set('last_sync', this.now().toISOString());
      this.changed();
    }
    const age = this.bundle ? this.now().getTime() - Date.parse(this.bundle.fetched_at) : Infinity;
    if (refresh || age > REFRESH_MS) await this.refresh();
    if (!skip.length && this.online) this.store.set('last_sync', this.now().toISOString());
  }

  private syncSoon() {
    if (this.soon) return;
    this.soon = setTimeout(() => { this.soon = null; void this.sync(); }, 1500);
  }

  // ---------------- people ----------------

  private byPin(pin: unknown): User {
    if (!/^\d{4,8}$/.test(String(pin ?? ''))) throw new Refuse(400, 'PIN must be 4-8 digits');
    const g = this.store.get<{ fails: number; until: number }>('pin_guard') ?? { fails: 0, until: 0 };
    const t = this.now().getTime();
    if (t < g.until) throw new Refuse(429, `Too many wrong PINs. Try again in ${Math.ceil((g.until - t) / 1000)} seconds.`);
    const u = this.need().users.find((x) => pinMatches(String(pin), x.pin_hash));
    if (u) { if (g.fails) this.store.set('pin_guard', null); return u; }
    g.fails += 1;
    if (g.fails % 5 === 0) g.until = t + Math.min(15, 2 ** (g.fails / 5 - 1)) * 60_000; // 1, 2, 4, 8, 15 minutes
    this.store.set('pin_guard', g);
    throw new Refuse(401, 'Invalid PIN');
  }
  private need(): Bundle { if (!this.bundle) throw new Refuse(503, 'Products have not downloaded yet. Connect to the internet.'); return this.bundle; }
  private person(u: User) {
    const s = this.need().store;
    return { user_id: u.user_id, username: u.username, full_name: u.full_name, role: u.role, assigned_store_id: s.store_id, assigned_store_name: s.name };
  }

  /** Prices now, including scheduled changes that fell due while offline. */
  private products(): any[] {
    const b = this.need();
    const due = b.scheduled.filter((c) => Date.parse(c.scheduled_at) <= this.now().getTime());
    if (!due.length) return b.plu;
    const changes = new Map<string, object>();
    for (const c of due) changes.set(c.plu_id, { ...changes.get(c.plu_id), ...c.payload });
    return b.plu.map((p) => (changes.has(p.plu_id) ? { ...p, ...changes.get(p.plu_id) } : p));
  }
  private priceOf(p: any): number {
    const own = Number(p[`store_${this.need().store.store_number}`] ?? 0);
    return round2(own > 0 ? own : Number(p.headoffice_price ?? 0));
  }

  // ---------------- requests from the screens ----------------

  async handle(r: ApiRequest): Promise<ApiReply> {
    try { return { status: 200, body: await this.route(r) }; } catch (e) {
      if (e instanceof Refuse) return { status: e.status, body: { error: e.message, ...e.extra } };
      if (e instanceof Offline) return { status: 503, body: { error: 'This needs the internet. Try again when the till is online.' } };
      if (e instanceof Revoked) return { status: 403, body: { error: 'This till has been disconnected by head office' } };
      console.error('Till error:', e);
      return { status: 500, body: { error: 'Something went wrong on this till' } };
    }
  }

  private async route(r: ApiRequest): Promise<unknown> {
    const at = `${r.method} ${r.path}`;
    if (at === 'GET app/tenant-info') { const t = this.need().tenant; return { name: t.name, slug: t.slug, schema_name: t.schema }; }
    if (this.revoked) throw new Revoked();

    if (at === 'POST pos/pin-login') {
      const u = this.byPin(r.body.pin); const b = this.need();
      const token = `local.${crypto.randomBytes(24).toString('base64url')}`;
      this.sessions.set(token, u);
      return { kind: 'user', tenant_slug: b.tenant.slug, tenant_schema: b.tenant.schema, store_number: b.store.store_number, user: this.person(u), pos_token: token, expires_in: 43200 };
    }
    if (at === 'POST pos/login') return { user: this.person(this.byPin(r.body.pin)) }; // the PIN is the proof
    const me = this.sessions.get(r.headers['x-pos-token'] || '');
    if (!me) throw new Refuse(401, 'Enter your PIN again');

    const b = this.need();
    switch (at) {
      case 'GET plu': return this.products();
      case 'GET plu_categories': return b.categories;
      case 'GET settings/currency': return b.currency;
      case 'GET settings/devices': return b.devices;
      case 'GET settings/receipt': return b.store;
      case 'GET settings/loyalty-cashback-percent': return { percent: b.cashback_percent };
      case 'POST sales/create': return this.sell(r.body, me);
      case 'GET sales': return this.listSales(r.query.date);
      case 'GET settings/scale-label': return b.label ?? { enabled: false };
      case 'GET settings/labels': return { ...(b.labels ?? { design: null, products: {} }), store: b.store };
      case 'POST sales/void': case 'POST sales/refund': await this.sendFirst(); return this.pass(r, me);
      case 'GET cash-ups/now': case 'POST cash-ups/close': await this.sendFirst(); return this.pass(r, me);
      case 'POST cash-ups/movement': return this.pass(r, me);
      case 'GET purchase-orders/pending': case 'POST purchase-orders/receive': return this.pass(r, me);
      case 'GET checklists': case 'GET loyalty-notifications/unseen': return this.passOrSaved(r, me);
      case 'GET pos/clock-status': case 'POST pos/clock-in': case 'PUT pos/clock-out': return this.clock(r, me);
    }
    if (r.method === 'GET' && r.path.startsWith('sales/receipt/')) { await this.sendFirst(); return this.pass(r, me); }
    if (r.method === 'GET' && r.path.startsWith('plu/ean/')) {
      const p = this.products().find((x) => x.ean && x.ean === decodeURIComponent(r.path.slice(8)));
      if (!p) throw new Refuse(404, 'Not found');
      return p;
    }
    if (r.method === 'GET' && r.path.startsWith('loyalty-cards/lookup/')) {
      try { return await this.pass(r, me); } catch (e) {
        if (!(e instanceof Offline)) throw e;
        const code = decodeURIComponent(r.path.slice(21)).replace(/^loyalty:/, '');
        const card = b.cards.find((c) => c.card_number === code);
        if (!card) throw new Refuse(404, 'Card not found');
        return { ...card, cashback_balance: 0, offline: true }; // earning works offline, spending does not
      }
    }
    throw new Refuse(404, 'Not available on this till');
  }

  /** Refunds and cash-ups are only right once head office has every sale from this till. */
  private async sendFirst() {
    if (!this.waiting()) return;
    if (this.running) await this.running;
    if (this.waiting()) await this.sync();
    if (this.waiting()) throw this.online ? new Refuse(503, 'Some sales are still being sent. Try again in a moment.') : new Offline();
  }

  /** Ask head office directly, as this till and this member of staff. */
  private async pass(r: ApiRequest, me: User): Promise<any> {
    const q = new URLSearchParams(r.query); q.delete('tenant_schema');
    const headers: Record<string, string> = { 'X-Staff-Id': me.user_id };
    if (r.headers['x-staff-pin']) headers['X-Staff-Pin'] = r.headers['x-staff-pin']!;
    const res = await this.call(r.method, `${r.path}${q.size ? `?${q}` : ''}`, r.method === 'GET' ? undefined : r.body, headers);
    if (res.status >= 400) { const { error, ...extra } = res.body || {}; throw new Refuse(res.status, error || 'Head office refused this', extra); }
    return res.body;
  }

  private async passOrSaved(r: ApiRequest, me: User): Promise<any> {
    const q = { ...r.query }; delete q.tenant_schema;
    const key = `cache:${r.path}?${JSON.stringify(q)}`;
    try { const v = await this.pass(r, me); this.store.set(key, v); return v; } catch (e) {
      if (e instanceof Offline) return this.store.get(key) ?? [];
      throw e;
    }
  }

  private async sell(body: any, me: User): Promise<unknown> {
    const b = this.need();
    const id = String(body.client_sale_id || crypto.randomUUID()).toLowerCase();
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Refuse(400, 'Bad sale id');
    const before = this.store.find<Sale>('sales', id);
    if (before) return { success: true, duplicate: true, transaction: before.body.receipt };

    const staff = body.pin ? this.byPin(body.pin) : me;
    if (!Array.isArray(body.items) || !body.items.length) throw new Refuse(400, 'A sale needs at least one item');
    if (!['cash', 'card', 'contactless', 'transfer', 'bank_transfer'].includes(body.payment_method)) throw new Refuse(400, 'Unknown payment method');
    const catalogue = new Map(this.products().map((p) => [p.plu_id, p]));
    const items = body.items.map((i: any) => {
      const p = catalogue.get(i.plu_id);
      if (!p) throw new Refuse(400, `Unknown product: ${i.plu_name}`);
      const quantity = round3(Number(i.quantity));
      if (!(quantity > 0) || quantity > 100_000) throw new Refuse(400, `Check the quantity of ${p.name}`);
      if (round2(Number(i.unit_price)) !== this.priceOf(p)) throw new Refuse(400, `Price mismatch for ${p.name}: expected ${this.priceOf(p)}`);
      const price = this.priceOf(p);
      // A scale label's own price wins, within the rounding of a gram and a penny
      const label = i.line_total == null ? undefined : round2(Number(i.line_total));
      if (label !== undefined && !(label >= 0 && Math.abs(label - quantity * price) <= price * 0.001 + 0.01)) throw new Refuse(400, `The label price does not match the weight of ${p.name}`);
      return { plu_id: p.plu_id, plu_name: p.name, quantity, unit_price: price, line_total: label, total_price: label ?? qtyPriceTotal(quantity, price), vat_class: p.vat_class };
    });
    const { discount, total } = basketTotals({ items, discount: Number(body.discount_amount) || 0 });
    if (Number(body.total_amount) !== total) throw new Refuse(400, 'The total has changed. Close this window and try again.');
    let cash: number | null = null;
    if (body.payment_method === 'cash') {
      cash = round2(Number(body.cash_given));
      if (!(cash >= total)) throw new Refuse(400, 'The cash given is less than the total');
    }

    // Spending cashback changes a shared balance, so only head office can approve it
    if (discount > 0) {
      let res;
      try { res = await this.pass({ method: 'POST', path: 'sales/create', query: {}, headers: {}, body: { ...body, client_sale_id: id, pin: body.pin } }, staff); } catch (e) {
        if (e instanceof Offline) throw new Refuse(503, 'Cashback can only be spent while online. Set it to 0 to carry on, or try again.');
        throw e;
      }
      this.store.add('sales', { id, at: res.transaction.created_at, owner: this.owner(), status: 'sent', body: { payload: null, receipt: res.transaction } });
      return res;
    }

    const at = this.now().toISOString();
    const vat = round2(items.reduce((s: number, i: any) => s + (i.vat_class === 'standard' ? round2((i.total_price * 20) / 120) : 0), 0));
    const receipt = {
      transaction_id: id, client_sale_id: id, store_id: b.store.store_id, staff_user_id: staff.user_id, served_by: staff.full_name, created_at: at, status: 'completed',
      total_amount: total, discount_amount: 0, vat_total: vat, payment_method: body.payment_method, payment_note: body.payment_note || null,
      cash_given: cash, change_due: cash === null ? null : round2(cash - total), loyalty_card_id: body.loyalty_card_id || null, sale_items: items,
    };
    const payload = {
      client_sale_id: id, sold_at: at, staff_user_id: staff.user_id, total_amount: total, payment_method: body.payment_method,
      payment_note: body.payment_note || null, loyalty_card_id: body.loyalty_card_id || null, cash_given: cash,
      items: items.map((i: any) => ({ plu_id: i.plu_id, plu_name: i.plu_name, quantity: i.quantity, unit_price: i.unit_price, ...(i.line_total === undefined ? {} : { line_total: i.line_total }) })),
    };
    this.store.add('sales', { id, at, owner: this.owner(), body: { payload, receipt } }); // on disk before we say it is paid
    this.changed();
    this.syncSoon();
    return { success: true, duplicate: false, transaction: receipt };
  }

  private async listSales(day?: string): Promise<unknown[]> {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(day || '') ? day! : null;
    const start = d ? new Date(`${d}T00:00:00`) : new Date(this.now().getTime() - 86_400_000);
    const end = d ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).toISOString() : '9999';
    const words = { pending: 'waiting to send', sent: 'completed', rejected: 'needs attention' } as const;
    const mine = this.store.between<Sale>('sales', this.owner(), start.toISOString(), end)
      .map((r) => ({ ...r.body.receipt, status: words[r.status] }));
    try {
      const res = await this.call('GET', `sales${d ? `?date=${d}` : ''}`, undefined, {}, 5000);
      if (res.status !== 200) return mine;
      const known = new Set(res.body.map((t: any) => t.client_sale_id));
      return [...mine.filter((t) => !known.has(t.client_sale_id)), ...res.body].sort((x, y) => (x.created_at < y.created_at ? 1 : -1));
    } catch (e) { if (e instanceof Offline) return mine; throw e; }
  }

  private async clock(r: ApiRequest, me: User): Promise<unknown> {
    const pin = r.body?.pin || r.headers['x-staff-pin'];
    const who = pin ? this.byPin(pin) : me;
    const key = `clock:${who.user_id}`;
    try {
      if (this.store.pending('clock', this.owner(), 1).length) { // earlier offline shifts go first
        await this.sync();
        if (this.store.pending('clock', this.owner(), 1).length) throw new Offline();
      }
      const res = await this.pass(r, who);
      this.store.set(key, r.method === 'GET' ? res : await this.pass({ ...r, method: 'GET', path: 'pos/clock-status', body: {} }, who).catch(() => null) ?? this.store.get(key));
      return res;
    } catch (e) { if (!(e instanceof Offline)) throw e; }

    const list = this.store.get<any[]>(key) ?? [];
    if (r.method === 'GET') return list;
    const at = this.now().toISOString(); const id = crypto.randomUUID();
    const open = list.find((x) => !x.clock_out);
    if (r.path === 'pos/clock-in') {
      if (open) throw new Refuse(400, 'Already clocked in');
      list.unshift({ timesheet_id: id, user_id: who.user_id, clock_in: at, clock_out: null });
    } else {
      if (!open) throw new Refuse(400, 'No open clock-in found');
      open.clock_out = at;
    }
    this.store.add('clock', { id, at, owner: this.owner(), body: { id, type: r.path === 'pos/clock-in' ? 'in' : 'out', user_id: who.user_id, at } });
    this.store.set(key, list.slice(0, 5));
    this.changed();
    return { success: true, timesheet: list[0] };
  }
}

