import { useState } from 'react';
import Modal from '../UI/Modal';
import PinPad from './PinPad';
import NumPad from './NumPad';
import { apiFetch } from '../../lib/api';
import { formatCurrency } from '../../lib/formatCurrency';
import { cleanNumber, round3 } from '../../lib/math';

interface Line { sale_item_id: string; plu_id: string | null; plu_name: string; quantity: number; unit_price: number; total_price: number; refunded: number }
interface Props { sale: any; storeId: string; onClose: () => void; onDone: (refund: any) => void }

const REASONS = ['Quality problem', 'Wrong item or weight', 'Customer changed their mind', 'Charged by mistake'];
const METHODS = [['cash', 'Cash'], ['card', 'Card'], ['transfer', 'Bank transfer']] as const;

/** Refund some or all of a sale. The server works out the exact amount. */
export default function RefundModal({ sale, storeId, onClose, onDone }: Props) {
  const lines: Line[] = sale.sale_items.map((i: any) => ({ ...i, quantity: Number(i.quantity), refunded: Number(i.refunded || 0) }));
  const left = (l: Line) => round3(l.quantity - l.refunded);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [active, setActive] = useState<string | null>(null); // the line the keypad types into
  const [restock, setRestock] = useState<Record<string, boolean>>({});
  const [method, setMethod] = useState<string>(sale.payment_method === 'cash' ? 'cash' : /transfer/.test(sale.payment_method) ? 'transfer' : 'card');
  const [reason, setReason] = useState(REASONS[0]);
  const [other, setOther] = useState('');
  const [pin, setPin] = useState('');
  const [needPin, setNeedPin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [id] = useState(() => crypto.randomUUID()); // pressing twice can never refund twice

  const chosen = lines.filter((l) => Number(qty[l.sale_item_id]) > 0);
  const gross = lines.reduce((s, l) => s + Number(l.total_price), 0);
  const paid = gross ? Number(sale.total_amount) / gross : 0;
  const estimate = chosen.reduce((s, l) => s + (Number(l.total_price) * Math.min(Number(qty[l.sale_item_id]), left(l))) / l.quantity, 0) * paid;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const res = await apiFetch('/api/sales/refund', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transaction_id: sale.transaction_id, client_sale_id: id, store_id: storeId, payment_method: method, reason: reason === 'other' ? other : reason, pin: pin || undefined,
          items: chosen.map((l) => ({ sale_item_id: l.sale_item_id, quantity: round3(Number(qty[l.sale_item_id])), restock: !!restock[l.sale_item_id] })),
        }),
      });
      const j = await res.json();
      if (res.ok) return onDone(j.transaction);
      if (j.need_manager_pin) { setNeedPin(true); setPin(''); }
      setError(j.error || 'The refund was not saved');
    } catch { setError('No connection. Nothing was refunded. Try again when the internet is back.'); } finally { setBusy(false); }
  };

  return (
    <Modal isOpen onClose={busy ? () => {} : onClose} title="Refund">
      <form onSubmit={submit} style={{ display: 'grid', gap: '16px' }}>
        <div style={{ overflowX: 'auto' }}>
          <table className="data-table">
            <thead><tr><th>Product</th><th>Sold</th><th>Refund</th><th title="Tick only if it can be sold again">Back on sale</th></tr></thead>
            <tbody>{lines.map((l) => (
              <tr key={l.sale_item_id}>
                <td>{l.plu_name}<div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>{formatCurrency(l.total_price)}{l.refunded > 0 ? `, ${l.refunded} already refunded` : ''}</div></td>
                <td>{l.quantity}</td>
                <td>{left(l) <= 0 ? 'Refunded' : (
                  <span style={{ display: 'flex', gap: '6px' }}>
                    <input className="form-input" style={{ width: '90px' }} type="text" inputMode="none" autoComplete="off" onFocus={() => setActive(l.sale_item_id)} aria-label={`How much ${l.plu_name} to refund`} value={qty[l.sale_item_id] ?? ''} placeholder="0" onChange={(e) => setQty({ ...qty, [l.sale_item_id]: cleanNumber(e.target.value, 3) })} />
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setQty({ ...qty, [l.sale_item_id]: String(left(l)) })}>All</button>
                  </span>)}</td>
                <td style={{ textAlign: 'center' }}><input type="checkbox" aria-label={`${l.plu_name} can be sold again`} disabled={left(l) <= 0} checked={!!restock[l.sale_item_id]} onChange={(e) => setRestock({ ...restock, [l.sale_item_id]: e.target.checked })} /></td>
              </tr>))}</tbody>
          </table>
        </div>
        {active && <NumPad value={qty[active] ?? ''} onChange={(v) => setQty({ ...qty, [active]: v })} decimals={lines.some((l) => l.sale_item_id === active && !Number.isInteger(l.quantity)) ? 3 : 0} label="Refund quantity keypad" />}
        <div><label className="form-label" htmlFor="refund-reason">Reason</label>
          <select id="refund-reason" className="form-input" style={{ width: '100%' }} value={reason} onChange={(e) => setReason(e.target.value)}>{REASONS.map((r) => <option key={r}>{r}</option>)}<option value="other">Something else</option></select>
          {reason === 'other' && <input className="form-input" style={{ width: '100%', marginTop: '8px' }} aria-label="Type the reason" placeholder="Type the reason" maxLength={200} value={other} onChange={(e) => setOther(e.target.value)} required />}</div>
        <div role="group" aria-label="How to give the money back" style={{ display: 'flex', gap: '8px' }}>
          {METHODS.map(([v, label]) => <button key={v} type="button" aria-pressed={method === v} className={`btn ${method === v ? 'btn-primary' : 'btn-ghost'}`} style={{ flex: 1 }} onClick={() => setMethod(v)}>{label}</button>)}
        </div>
        {method === 'card' && <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>Refund the card on the card machine first. Confirm here only when it says approved.</p>}
        {needPin && <div role="group" aria-label="Manager PIN"><div className="form-label" style={{ textAlign: 'center' }}>Manager PIN</div><PinPad value={pin} onChange={(v) => { setPin(v); setError(null); }} /></div>}
        {error && <p role="alert" style={{ color: 'var(--error)' }}>{error}</p>}
        <button className="btn btn-primary" style={{ padding: '14px' }} disabled={busy || !chosen.length || (needPin && pin.length < 4)}>{busy ? 'Saving…' : `Refund ${formatCurrency(estimate)}`}</button>
      </form>
    </Modal>
  );
}
