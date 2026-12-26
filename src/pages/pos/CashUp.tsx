import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { formatCurrency, getCurrencySymbol } from '../../lib/formatCurrency';
import { cleanNumber, round2 } from '../../lib/math';
import { useAppStore } from '../../store/appStore';
import { deviceManager } from '../../devices/DeviceManager';
import { buildCashUpLines } from '../../devices/escpos';
import Modal from '../../components/UI/Modal';
import PinPrompt from '../../components/Pos/PinPrompt';
import NumPad from '../../components/Pos/NumPad';

interface Figures { sales_count: number; refund_count: number; void_count: number; refunds: number; net_sales: number; cash: number; card: number; transfer: number; late_voids: number; float_start: number; first_time: boolean; since: string; expected_cash: number; movement_total: number; movements: Array<{ amount: number; reason: string; by: string; at: string }> }

const NOTES = [50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01];
const Row = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => (
  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '16px', padding: '7px 0', borderBottom: '1px solid var(--border-light)', fontWeight: strong ? 700 : 400 }}><span>{label}</span><span style={{ fontFamily: 'monospace' }}>{value}</span></div>
);

/** Count the drawer at the end of the day and compare it with what the till expects. */
export default function CashUp() {
  const storeId = sessionStorage.getItem('pos_store_id') || '';
  const storeName = sessionStorage.getItem('pos_store_name') || 'Store';
  const addToast = useAppStore((s) => s.addToast);
  const { currencyConfig, fetchCurrencyConfig } = useAppStore();
  const [f, setF] = useState<Figures | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [count, setCount] = useState<Record<string, string>>({});
  const [floatStart, setFloatStart] = useState('');
  const [floatLeft, setFloatLeft] = useState('');
  const [active, setActive] = useState<string | null>(null); // the box the keypad types into
  const [note, setNote] = useState('');
  const [askPin, setAskPin] = useState<'close' | 'move' | null>(null);
  const [move, setMove] = useState<{ out: boolean; amount: string; reason: string } | null>(null);
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      const r = await apiFetch(`/api/cash-ups/now?store_id=${encodeURIComponent(storeId)}`);
      const j = await r.json();
      if (r.ok) setF(j); else setProblem(j.error || 'The figures could not be loaded');
    } catch { setProblem('Cashing up needs the internet. Try again when the till is online.'); }
  }, [storeId]);
  useEffect(() => { void load(); void fetchCurrencyConfig(); }, [load, fetchCurrencyConfig]);

  const values = currencyConfig ? [...currencyConfig.notes, ...currencyConfig.coins].sort((a, b) => b - a) : NOTES;
  const counted = round2(values.reduce((s, v) => s + Math.round(v * 100) * (Math.max(0, Math.floor(Number(count[v]) || 0))), 0) / 100);
  const started = Object.values(count).some((v) => v !== '');
  const expected = f ? round2(f.expected_cash + (f.first_time ? Number(floatStart) || 0 : 0)) : 0;
  const diff = round2(counted - expected);

  const post = async (path: string, body: object) => {
    const r = await apiFetch(`/api/cash-ups/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ store_id: storeId, ...body }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Not saved');
    return j;
  };
  const print = async (c: any) => {
    if (!deviceManager.canPrint) return addToast('error', 'No receipt printer is connected');
    const p = await deviceManager.print(buildCashUpLines(c, { name: storeName }, getCurrencySymbol()));
    if (p) addToast('error', `Printer: ${p}`);
  };
  const withPin = async (pin: string) => {
    const what = askPin; setAskPin(null); setBusy(true);
    try {
      if (what === 'move' && move) {
        await post('movement', { pin, amount: (move.out ? -1 : 1) * Math.abs(Number(move.amount)), reason: move.reason });
        setMove(null); addToast('success', 'Saved'); await deviceManager.openDrawer(); await load();
      } else {
        const c = await post('close', { pin, counted_cash: counted, float_start: Number(floatStart) || 0, float_left: Number(floatLeft) || 0, expected_cash: expected, count, note });
        setResult(c); setCount({}); setNote(''); setFloatLeft(''); setFloatStart('');
        if (deviceManager.canPrint) void print(c);
        await load();
      }
    } catch (e) { addToast('error', (e as Error).message); await load(); } finally { setBusy(false); }
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px', marginBottom: '20px' }}>
        <div><h2>Cash-up</h2><p style={{ color: 'var(--text-muted)', marginTop: '4px' }}>{f ? `Everything since ${new Date(f.since).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : storeName}</p></div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <button className="btn btn-ghost" disabled={!f} onClick={() => setMove({ out: true, amount: '', reason: '' })}>Take Cash Out</button>
          <button className="btn btn-ghost" disabled={!f} onClick={() => setMove({ out: false, amount: '', reason: '' })}>Put Cash In</button>
          <button className="btn btn-ghost" onClick={load}>Refresh</button>
        </div>
      </div>
      {problem && <div className="card" role="alert" style={{ padding: '20px', marginBottom: '16px' }}>{problem}</div>}
      {!f && !problem && <div className="spinner" />}
      {f && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '16px', alignItems: 'start' }}>
          <section className="card" style={{ padding: '20px' }}>
            <h3 style={{ marginBottom: '12px' }}>1. Count the drawer</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px 16px' }}>
              {values.map((v) => (
                <label key={v} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ width: '46px', textAlign: 'right', fontWeight: 600 }}>{v >= 1 ? `${getCurrencySymbol()}${v}` : `${Math.round(v * 100)}p`}</span>
                  <input className="form-input" style={{ width: '100%', minWidth: 0 }} type="text" inputMode="none" autoComplete="off" placeholder="0" onFocus={() => setActive(String(v))} aria-label={`How many ${v >= 1 ? `${getCurrencySymbol()}${v}` : `${Math.round(v * 100)}p`}`} value={count[v] ?? ''} onChange={(e) => setCount({ ...count, [v]: cleanNumber(e.target.value) })} />
                </label>))}
            </div>
            {active !== null && values.some((v) => String(v) === active) && <NumPad value={count[active] ?? ''} onChange={(n) => setCount({ ...count, [active]: n })} label="Count keypad" />}
            <div style={{ marginTop: '14px', fontSize: '1.3rem', fontWeight: 700, display: 'flex', justifyContent: 'space-between' }}><span>Counted</span><span>{formatCurrency(counted)}</span></div>
          </section>
          <section className="card" style={{ padding: '20px' }}>
            <h3 style={{ marginBottom: '12px' }}>2. Check the difference</h3>
            {f.first_time && <label style={{ display: 'block', marginBottom: '12px' }}><span className="form-label">Cash in the drawer when you opened</span>
              <input className="form-input" type="text" inputMode="none" autoComplete="off" placeholder="0.00" value={floatStart} onFocus={() => setActive('start')} onChange={(e) => setFloatStart(cleanNumber(e.target.value, 2))} /></label>}
            {f.first_time && active === 'start' && <NumPad value={floatStart} onChange={setFloatStart} decimals={2} label="Opening cash keypad" />}
            <Row label="Float at start" value={formatCurrency(f.first_time ? Number(floatStart) || 0 : f.float_start)} />
            <Row label="Cash sales, less cash refunds" value={formatCurrency(f.cash)} />
            {f.late_voids > 0 && <Row label="Earlier sales voided since" value={formatCurrency(-f.late_voids)} />}
            {f.movements.map((m, i) => <Row key={i} label={`${m.reason} (${m.by})`} value={formatCurrency(m.amount)} />)}
            <Row label="Should be in the drawer" value={formatCurrency(expected)} strong />
            {started && <div role="status" style={{ marginTop: '12px', padding: '12px', borderRadius: '8px', fontWeight: 700, textAlign: 'center', background: diff === 0 ? 'rgba(103,255,166,0.15)' : 'rgba(255,200,87,0.18)' }}>{diff === 0 ? 'Exact' : `${formatCurrency(Math.abs(diff))} ${diff > 0 ? 'over' : 'short'}`}</div>}
            <h4 style={{ margin: '18px 0 6px' }}>Takings</h4>
            <Row label={`${f.sales_count} ${f.sales_count === 1 ? 'sale' : 'sales'}`} value={formatCurrency(f.net_sales - f.refunds)} />
            <Row label={`${f.refund_count} ${f.refund_count === 1 ? 'refund' : 'refunds'}`} value={formatCurrency(f.refunds)} />
            <Row label="Card (check against the card machine)" value={formatCurrency(f.card)} />
            <Row label="Bank transfer" value={formatCurrency(f.transfer)} />
            <Row label="Net sales" value={formatCurrency(f.net_sales)} strong />
          </section>
          <section className="card" style={{ padding: '20px' }}>
            <h3 style={{ marginBottom: '12px' }}>3. Close</h3>
            <label style={{ display: 'block', marginBottom: '12px' }}><span className="form-label">Float to leave for tomorrow</span>
              <input className="form-input" type="text" inputMode="none" autoComplete="off" placeholder="0.00" value={floatLeft} onFocus={() => setActive('left')} onChange={(e) => setFloatLeft(cleanNumber(e.target.value, 2))} /></label>
            {active === 'left' && <NumPad value={floatLeft} onChange={setFloatLeft} decimals={2} label="Float keypad" />}
            <Row label="To bank" value={formatCurrency(Math.max(0, counted - (Number(floatLeft) || 0)))} strong />
            <label style={{ display: 'block', margin: '12px 0' }}><span className="form-label">Note (optional)</span>
              <textarea className="form-input" style={{ width: '100%' }} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder={diff !== 0 && started ? 'Why might it be different?' : ''} /></label>
            <button className="btn btn-primary" style={{ width: '100%', padding: '14px' }} disabled={busy || !started || (Number(floatLeft) || 0) > counted} onClick={() => { setActive(null); setAskPin('close'); }}>{busy ? 'Saving…' : 'Close Cash-up'}</button>
          </section>
        </div>
      )}

      <PinPrompt isOpen={!!askPin} onClose={() => setAskPin(null)} title="Enter your PIN" onSuccess={(_u, pin) => void withPin(pin)} />
      {move && !askPin && (
        <Modal isOpen onClose={() => setMove(null)} title={move.out ? 'Take Cash Out' : 'Put Cash In'}>
          <form style={{ display: 'grid', gap: '14px' }} onSubmit={(e) => { e.preventDefault(); if (Number(move.amount) > 0) { setActive(null); setAskPin('move'); } }}>
            <label><span className="form-label">Amount</span><input className="form-input" style={{ width: '100%' }} type="text" inputMode="none" autoComplete="off" required autoFocus placeholder="0.00" value={move.amount} onChange={(e) => setMove({ ...move, amount: cleanNumber(e.target.value, 2) })} /></label>
            <NumPad value={move.amount} onChange={(amount) => setMove({ ...move, amount })} decimals={2} label="Amount keypad" />
            <label><span className="form-label">What for?</span><input className="form-input" style={{ width: '100%' }} required maxLength={200} placeholder={move.out ? 'Milk for the staff room' : 'Extra change from the bank'} value={move.reason} onChange={(e) => setMove({ ...move, reason: e.target.value })} /></label>
            <button className="btn btn-primary">Continue</button>
          </form>
        </Modal>)}
      {result && (
        <Modal isOpen onClose={() => setResult(null)} title="Cash-up Closed">
          <Row label="Expected" value={formatCurrency(result.expected_cash)} /><Row label="Counted" value={formatCurrency(result.counted_cash)} />
          <Row label={Number(result.difference) === 0 ? 'Exact' : Number(result.difference) > 0 ? 'Over' : 'Short'} value={formatCurrency(result.difference)} strong />
          <Row label="Left in the drawer" value={formatCurrency(result.float_left)} /><Row label="To bank" value={formatCurrency(Number(result.counted_cash) - Number(result.float_left))} strong />
          <div style={{ display: 'flex', gap: '8px', marginTop: '16px' }}>{deviceManager.canPrint && <button className="btn btn-ghost" style={{ flex: 1 }} onClick={() => print(result)}>Print Again</button>}<button className="btn btn-primary" style={{ flex: 1 }} onClick={() => setResult(null)}>Done</button></div>
        </Modal>)}
    </div>
  );
}
