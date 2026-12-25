import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { buildReceipt, buildReceiptLines, layout } from '../../src/devices/escpos.ts';
import { ScaleParser } from '../../src/devices/scaleProtocol.ts';
import { basketTotals, qtyPriceTotal } from '../../src/lib/math.ts';
import { print } from '../src/printer.ts';
import { ScaleService, type Port, type SerialAccess } from '../src/scale.ts';

const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const DIGI = { protocol: 'digi' as const, poll: 'auto' };
// Frame from the DS-781/782 service manual: status 42h, condition 42h (stable)
const digi = (net: string, status = '\x42', cond = '\x42', rest = '\r401.200\rU01.500\rT005.184') => `${status}${cond}\r0${net}${rest}\r\n`;
const kg = (p: any, s: string) => new ScaleParser(p).push(bytes(s)).map((e) => ('weight' in e ? [e.weight.kg, e.weight.stable] : e.error));

test('DIGI DS-782: weight, steady flag, negative, errors, split packets', () => {
  assert.deepEqual(kg(DIGI, digi('03.456')), [[3.456, true]]); assert.deepEqual(kg(DIGI, digi('003.456')), [[3.456, true]]);
  assert.deepEqual(kg(DIGI, digi('00.500', '\x40', '\x40', '')), [[0.5, false]]); assert.deepEqual(kg(DIGI, digi('00.120', '\x40', '\x46')), [[-0.12, true]]);
  assert.match(kg(DIGI, digi('      ', '\x40', '\x48'))[0] as string, /Too much/); assert.match(kg(DIGI, digi('00.500', '\x50'))[0] as string, /pounds/);
  const p = new ScaleParser(DIGI); const f = `\x06${digi('01.250')}`; let n = 0; for (const c of f) n += p.push(bytes(c)).length; assert.equal(n, 1);
  assert.deepEqual(kg(DIGI, 'garbage\r\n\n0\r\n'), []);
});
test('other scales: grams, pounds, steady rules, custom patterns', () => {
  const A = { protocol: 'ascii' as const };
  assert.deepEqual(kg(A, 'ST,GS,+ 0.500kg\r\n'), [[0.5, true]]); assert.deepEqual(kg(A, '  500 g\r\n'), [[0.5, false]]); assert.deepEqual(kg(A, 'US,GS,- 0.120kg\r\n'), [[-0.12, false]]);
  assert.deepEqual(kg(A, '1.0kg\r\n1.0kg\r\n1.0kg\r\n').map((x: any) => x[1]), [false, false, true]);
  assert.deepEqual(kg({ protocol: 'custom', regex: 'W(\\d+)', unit: 'g' }, 'W00750\r'), [[0.75, false]]);
});
test('receipt: £ prints, amounts line up, VAT shown, long names wrap', () => {
  const tx = { client_sale_id: 'abcdef12-0', created_at: '2026-12-25T10:00:00Z', payment_method: 'cash', total_amount: 14.1, cash_given: 20, change_due: 5.9, vat_total: 0.6, sale_items: [{ plu_name: 'Dry Aged Ribeye Steak With An Extremely Long Name On It', quantity: 0.5, unit_price: 20.99, total_price: 10.5 }, { plu_name: 'Pie', quantity: 1, unit_price: 3.6, total_price: 3.6 }] };
  const lines = buildReceiptLines(tx, { name: 'Shop', vat_number: 'GB1' }); const rows = lines.flatMap((l) => layout(l, 32)); assert.ok(rows.every((r) => r.length <= 32), rows.find((r) => r.length > 32));
  const text = rows.join('\n'); for (const w of ['VAT No. GB1', '0.500 kg @ £20.99/kg', 'Includes VAT at 20%', 'ABCDEF12']) assert.ok(text.includes(w), w);
  const b = buildReceipt(lines); assert.ok(b.includes(0x9c)); assert.ok(!b.includes(0xc2)); assert.deepEqual([...b.slice(-3)], [0x1d, 0x56, 0]);
});
test('money: half pennies round up like the database', () => {
  assert.equal(qtyPriceTotal(0.5, 20.99), 10.5); assert.equal(qtyPriceTotal(1.005, 1), 1.01); assert.equal(basketTotals({ items: [{ quantity: 3, unit_price: 0.1 }, { quantity: 0.333, unit_price: 9.99 }] }).total, 3.63);
});
test('network printer gets the bytes; a dead one gives a clear message', async () => {
  const got: Buffer[] = []; const srv = net.createServer((s) => s.on('data', (d) => got.push(d))).listen(0); await new Promise((r) => srv.once('listening', r)); const port = (srv.address() as net.AddressInfo).port;
  await print({ type: 'network', target: `127.0.0.1:${port}` }, {}, bytes('hello'), ''); await new Promise((r) => setTimeout(r, 50)); assert.equal(Buffer.concat(got).toString(), 'hello'); srv.close();
  await assert.rejects(print({ type: 'network', target: '127.0.0.1:1' }, {}, bytes('x'), '')); await assert.rejects(print({ type: 'network', target: 'a b;c' }, {}, bytes('x'), ''), /not valid/);
});
test('scale is found on the right port, survives being unplugged, never shows an old weight', async () => {
  let ports = ['COM1', 'COM3', 'COM4']; const opened: string[] = []; let live: { data: (b: Uint8Array) => void; close: () => void } | null = null; let talk = true;
  const serial: SerialAccess = { list: async () => ports, open: async (path): Promise<Port> => {
    opened.push(path); let data = (_: Uint8Array) => {}; let closed = () => {};
    if (path === 'COM4') live = { data: (b) => data(b), close: () => closed() };
    return { write: (d) => { if (path === 'COM4' && d[0] === 5 && talk) data(bytes(`\x06${digi('00.750')}`)); }, close: () => {}, onData: (f) => { data = f; }, onClose: (f) => { closed = f; } };
  } };
  const seen: any[] = []; let port = ''; const s = new ScaleService(serial, { report: (x) => seen.push(x), remembered: null, remember: (p) => { port = p; } });
  const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 50)); assert.ok(f(), JSON.stringify(seen.at(-1))); };
  s.configure(DIGI, '', 'COM1'); await until(() => seen.at(-1)?.weight?.kg === 0.75); assert.equal(port, 'COM4'); assert.ok(!opened.includes('COM1'));
  talk = false; await until(() => seen.at(-1)?.weight === null && /No weight/.test(seen.at(-1).message)); talk = true; await until(() => seen.at(-1)?.weight?.kg === 0.75);
  ports = ['COM1']; live!.close(); await until(() => seen.at(-1)?.link === 'error'); ports = ['COM1', 'COM4']; await until(() => seen.at(-1)?.weight?.kg === 0.75); s.stop();
});
