import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Engine } from '../src/engine.ts';
import { Store } from '../src/store.ts';
import { download, isNewer } from '../src/update.ts';

const pin = (p: string) => { const salt = 'aa'; let b = Buffer.from(`${salt}:${p}`); for (let i = 0; i < 1000; i++) b = crypto.createHash('sha256').update(b).digest(); return `sha256$${salt}$${b.toString('hex')}`; };
const RIB = '11111111-1111-4111-8111-111111111111', PIE = '22222222-2222-4222-8222-222222222222';

/** A pretend head office whose connection can be cut, or can drop just after saving. */
function office() {
  const o = { up: true, dropReply: false, down500: '' as string, revoked: false, received: new Map<string, any>(), calls: [] as string[], price: 20.99, store: 'S1', clock: [] as any[] };
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const f = async (u: any, init: any) => {
    const p = new URL(String(u)).pathname.replace('/api/', ''); o.calls.push(p);
    if (!o.up) throw new TypeError('fetch failed');
    const body = init?.body ? JSON.parse(init.body) : {};
    if (p === 'tills/activate') return reply({ device_token: 'tok', device_id: 'd1', name: 'Front', tenant_name: 'Alpha' });
    if (o.revoked) return reply({ error: 'TILL_REVOKED' }, 401);
    assert.equal(init.headers['X-Device-Token'], 'tok');
    if (p === 'tills/bundle') return reply({
      fetched_at: new Date().toISOString(), tenant: { name: 'Alpha', slug: 'alpha', schema: 'tenant_a' }, store: { store_id: o.store, name: 'One', store_number: '001', vat_number: 'GB1', address: 'x', postcode: 'y' },
      plu: [{ plu_id: RIB, name: 'Ribeye', headoffice_price: o.price, vat_class: 'zero_rated', uses_scale: true }, { plu_id: PIE, name: 'Pie', headoffice_price: 3.6, vat_class: 'standard', ean: '5012345678900' }],
      categories: [], users: [{ user_id: 'sam', full_name: 'Sam', username: 'sam', role: 'user', pin_hash: pin('1111') }, { user_id: 'mo', full_name: 'Mo', username: 'mo', role: 'admin', pin_hash: pin('900002') }],
      cards: [{ card_id: 'c1', card_number: 'LC-1', customer_name: 'Ann', cashback_balance: 5 }], scheduled: [{ id: 'x', plu_id: PIE, payload: { headoffice_price: 4 }, scheduled_at: '2030-01-01T00:00:00Z' }],
      devices: { scale: { enabled: false } }, label: { enabled: true, pattern: '2XIIIIIVVVVVC', value: 'price' }, update: { version: '1.1.0', url: 'https://x/a.exe', sha512: 'a'.repeat(128) }, currency: { symbol: '£' }, cashback_percent: 5,
    });
    if (p === 'tills/sync') {
      if (o.down500 && body.sales.some((s: any) => s.client_sale_id === o.down500)) return reply({ error: 'boom' }, 500);
      const out = { sales: body.sales.map((s: any) => { if (s.payment_note === 'BAD') return { id: s.client_sale_id, status: 'rejected', error: 'no' }; if (!o.received.has(s.client_sale_id)) o.received.set(s.client_sale_id, s); return { id: s.client_sale_id, status: 'ok' }; }), clock: body.clock.map((c: any) => { o.clock.push(c); return { id: c.id, status: 'ok' }; }) };
      if (o.dropReply) { o.dropReply = false; throw new TypeError('connection reset'); }
      return reply(out);
    }
    if (p === 'sales/refund' || p.startsWith('cash-ups/') || p.startsWith('sales/receipt/')) return reply({ ok: p, sent: o.received.size });
    if (p === 'sales') return reply([]);
    return reply({ error: 'x' }, 404);
  };
  return Object.assign(o, { fetch: f as unknown as typeof fetch });
}

async function till(o: ReturnType<typeof office>, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'till-')), key = Buffer.alloc(32, 7)) {
  const clock = { t: new Date() };
  const store = new Store(path.join(dir, 't.db'), key);
  const e = new Engine({ store, version: '1', defaultServer: 'https://x.test', fetch: o.fetch, now: () => clock.t });
  if (!e.status().paired) assert.deepEqual(await e.pair('x.test', 'ABCDE12345'), { ok: true });
  await e.sync();
  let token = '';
  const api = (method: string, p: string, body: any = {}, query = {}) => e.handle({ method, path: p, body, query, headers: { 'x-pos-token': token } });
  const login = async (p = '1111') => { const r: any = await api('POST', 'pos/pin-login', { pin: p }); if (r.status === 200) token = r.body.pos_token; return r; };
  await login();
  const sale = (x: any = {}) => ({ client_sale_id: crypto.randomUUID(), pin: '1111', items: [{ plu_id: RIB, plu_name: 'Ribeye', quantity: 0.5, unit_price: o.price }], total_amount: 10.5, payment_method: 'cash', cash_given: 20, ...x });
  return { e, api, login, sale, dir, key, clock, store, close: () => { e.stop(); store.close(); } };
}

test('sells offline, survives a restart, then sends once', async () => {
  const o = office(); const a = await till(o); o.up = false;
  const s = a.sale(); const r: any = await a.api('POST', 'sales/create', s);
  assert.equal(r.status, 200); assert.equal(r.body.transaction.change_due, 9.5); assert.equal(a.e.status().pending, 1);
  const again: any = await a.api('POST', 'sales/create', s); assert.equal(again.body.duplicate, true); assert.equal(a.e.status().pending, 1);
  const list: any = await a.api('GET', 'sales'); assert.equal(list.body[0].status, 'waiting to send');
  a.close();
  const b = await till(o, a.dir); assert.equal(b.e.status().pending, 1); assert.equal(b.e.status().online, false);
  o.up = true; await b.e.sync(); assert.equal(o.received.size, 1); assert.equal(b.e.status().pending, 0); assert.ok(b.e.status().last_sync);
  b.close();
});

test('connection drops after head office saved it: sent again, recorded once', async () => {
  const o = office(); const a = await till(o); await a.api('POST', 'sales/create', a.sale());
  o.dropReply = true; await a.e.sync(); assert.equal(a.e.status().pending, 1); assert.equal(o.received.size, 1);
  await a.e.sync(); assert.equal(a.e.status().pending, 0); assert.equal(o.received.size, 1); a.close();
});

test('200 offline sales go up in batches; one bad record does not block the rest', async () => {
  const o = office(); const a = await till(o); o.up = false; const ids: string[] = [];
  for (let i = 0; i < 200; i++) { const s = a.sale(i === 60 ? { payment_note: 'BAD' } : {}); ids.push(s.client_sale_id); await a.api('POST', 'sales/create', s); }
  o.up = true; o.down500 = ids[10]; await a.e.sync();
  assert.equal(o.received.size, 198); assert.deepEqual([a.e.status().pending, a.e.status().problems], [1, 1]); assert.equal(a.e.problems()[0].error, 'no');
  o.down500 = ''; await a.e.sync(); assert.equal(o.received.size, 199); assert.equal(a.e.status().pending, 0); a.close();
});

test('refuses wrong prices, short cash, made-up products and spending cashback offline', async () => {
  const o = office(); const a = await till(o); o.up = false;
  const bad = async (x: any, re: RegExp, status = 400) => { const r: any = await a.api('POST', 'sales/create', a.sale(x)); assert.equal(r.status, status); assert.match(r.body.error, re); };
  await bad({ items: [{ plu_id: RIB, plu_name: 'R', quantity: 1, unit_price: 1 }], total_amount: 1 }, /Price mismatch/);
  await bad({ cash_given: 5 }, /less than/); await bad({ items: [{ plu_id: 'zz', plu_name: 'R', quantity: 1, unit_price: 1 }] }, /Unknown product/);
  await bad({ loyalty_card_id: 'c1', discount_amount: 2, total_amount: 8.5 }, /only be spent while online/, 503);
  const card: any = await a.api('GET', 'loyalty-cards/lookup/LC-1'); assert.equal(card.body.cashback_balance, 0); assert.equal(a.e.status().pending, 0); a.close();
});

test('scheduled price goes live offline', async () => {
  const o = office(); const a = await till(o); o.up = false;
  const p = async () => ((await a.api('GET', 'plu')).body as any[]).find((x) => x.plu_id === PIE).headoffice_price;
  assert.equal(await p(), 3.6); a.clock.t = new Date('2030-01-02'); assert.equal(await p(), 4); a.close();
});

test('five wrong PINs lock the till for a while, even after a restart', async () => {
  const o = office(); const a = await till(o); const r = [];
  for (let i = 0; i < 6; i++) r.push((await a.login('0000')).status); assert.deepEqual(r, [401, 401, 401, 401, 401, 429]);
  a.close(); const s = new Store(path.join(a.dir, 't.db'), a.key); const e = new Engine({ store: s, version: '1', defaultServer: '', fetch: o.fetch });
  assert.equal((await e.handle({ method: 'POST', path: 'pos/pin-login', query: {}, headers: {}, body: { pin: '1111' } })).status, 429); s.close();
});

test('nothing works without a PIN; unknown routes are not passed on', async () => {
  const o = office(); const a = await till(o); const n = o.calls.length;
  assert.equal((await a.e.handle({ method: 'GET', path: 'plu', query: {}, headers: {}, body: {} })).status, 401);
  for (const [m, p] of [['GET', 'users'], ['PUT', `plu/${RIB}`], ['GET', 'tills/bundle'], ['GET', 'admin/tenants'], ['GET', 'sales/../users']]) assert.equal((await a.api(m, p)).status, 404);
  assert.equal(o.calls.length, n); a.close();
});

test('file on disk shows no names, PINs, tokens or prices; wrong key cannot open it', async () => {
  const o = office(); const a = await till(o); await a.api('POST', 'sales/create', a.sale()); a.close();
  const raw = fs.readdirSync(a.dir).map((f) => fs.readFileSync(path.join(a.dir, f)).toString('latin1')).join('');
  for (const w of ['Ribeye', 'Sam', 'sha256$', '"tok"', 'LC-1', 'total_amount']) assert.ok(!raw.includes(w), w);
  const s = new Store(path.join(a.dir, 't.db'), Buffer.alloc(32, 8)); assert.throws(() => s.get('bundle')); s.close();
});

test('disconnected till stops selling but keeps its unsent sales; they never go to another store', async () => {
  const o = office(); const a = await till(o); o.up = false; await a.api('POST', 'sales/create', a.sale()); o.up = true; o.revoked = true; await a.e.sync();
  assert.equal(a.e.status().revoked, true); assert.equal((await a.login()).status, 403); assert.equal(a.e.status().pending, 1);
  o.revoked = false; o.store = 'S2'; await a.e.pair('https://x.test', 'c'); await a.e.sync(); assert.equal(o.received.size, 0); assert.equal(a.e.status().problems, 1);
  o.store = 'S1'; await a.e.pair('https://x.test', 'c'); await a.e.sync(); await a.e.sync(); assert.equal(o.received.size, 1); assert.equal(a.e.status().problems, 0); a.close();
});

test('clocking in and out works offline and is sent in order', async () => {
  const o = office(); const a = await till(o); o.up = false;
  assert.equal((await a.api('POST', 'pos/clock-in', { pin: '1111' })).status, 200); assert.equal((await a.api('POST', 'pos/clock-in', { pin: '1111' })).status, 400);
  a.clock.t = new Date(Date.now() + 3600_000); assert.equal((await a.api('PUT', 'pos/clock-out', { pin: '1111' })).status, 200);
  o.up = true; await a.e.sync(); assert.deepEqual(o.clock.map((c) => c.type), ['in', 'out']); a.close();
});

test('only secure addresses are accepted', async () => {
  const o = office(); const s = new Store(':memory:', Buffer.alloc(32, 1)); const e = new Engine({ store: s, version: '1', defaultServer: '', fetch: o.fetch });
  assert.match((await e.pair('http://shop.example', 'x')).error!, /https/); assert.equal(o.calls.length, 0); s.close();
});

test('refunds and cash-ups wait until every offline sale has been sent', async () => {
  const o = office(); const a = await till(o); o.up = false;
  await a.api('POST', 'sales/create', a.sale());
  for (const [m, p] of [['GET', 'cash-ups/now'], ['POST', 'cash-ups/close'], ['POST', 'sales/refund'], ['GET', 'sales/receipt/abcdef12']]) assert.equal((await a.api(m, p)).status, 503, p);
  o.up = true;
  const r: any = await a.api('GET', 'cash-ups/now');
  assert.equal(r.status, 200); assert.equal(r.body.sent, 1); assert.equal(a.e.status().pending, 0); a.close();
});
test('scale label price is charged to the penny offline, and a wrong one is refused', async () => {
  const o = office(); const a = await till(o); o.up = false;
  const item = { plu_id: RIB, plu_name: 'Ribeye', quantity: 0.477, unit_price: 20.99, line_total: 10.01 };
  const r: any = await a.api('POST', 'sales/create', a.sale({ items: [item], total_amount: 10.01 }));
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.transaction.sale_items[0].total_price, 10.01);
  assert.equal((await a.api('POST', 'sales/create', a.sale({ items: [{ ...item, line_total: 5 }], total_amount: 5 }))).status, 400);
  o.up = true; await a.e.sync(); assert.equal([...o.received.values()][0].items[0].line_total, 10.01); a.close();
});
test('updates: only newer versions, only the published file', async () => {
  assert.ok(isNewer('1.10.0', '1.9.9')); assert.ok(!isNewer('1.0.0', '1.0.0')); assert.ok(!isNewer('0.9.0', '1.0.0'));
  const o = office(); const a = await till(o); assert.equal(a.e.release()?.version, '1.1.0'); assert.equal(a.e.status().update, '1.1.0'); a.close();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-')); const file = Buffer.from('installer'); const sha512 = crypto.createHash('sha512').update(file).digest('hex');
  const get = (async () => new Response(file)) as unknown as typeof fetch; const rel = { version: '1.1.0', url: 'https://x/a.exe', sha512 };
  assert.ok(fs.readFileSync(await download(rel, dir, get)).equals(file));
  await assert.rejects(download({ ...rel, sha512: 'b'.repeat(128) }, dir, get), /not the one/); assert.deepEqual(fs.readdirSync(dir), []);
  await assert.rejects(download({ ...rel, url: 'http://x/a.exe' }, dir, get), /not valid/);
  await assert.rejects(download(rel, dir, (async () => { throw new Error('x'); }) as unknown as typeof fetch), /could not be downloaded/);
});
