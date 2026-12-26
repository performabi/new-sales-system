import { useState } from 'react';
import Modal from '../UI/Modal';
import NumPad from './NumPad';
import { cleanNumber } from '../../lib/math';

interface PaymentModalProps {
  onClose: () => void;
  /** Resolves to an error message, or null when the sale is recorded. */
  onPay: (method: string, note?: string, amountTendered?: number) => Promise<string | null>;
  total: number;
  currencySymbol: string;
}

const METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'contactless', label: 'Contactless' },
  { value: 'transfer', label: 'Bank Transfer' },
];
const field = { width: '100%', padding: '10px 12px', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.2)', background: 'rgba(0,0,0,0.3)', color: '#fff' };

/** Mounted fresh for each payment, so the last customer's cash never carries over. */
export default function PaymentModal({ onClose, onPay, total, currencySymbol }: PaymentModalProps) {
  const [method, setMethod] = useState('cash');
  const [note, setNote] = useState('');
  const [tendered, setTendered] = useState(total.toFixed(2));
  const [submitting, setSubmitting] = useState(false);
  const [padOpen, setPadOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cash = Number(tendered) || 0;
  const change = Math.round((cash - total) * 100) / 100;
  const byMachine = method === 'card' || method === 'contactless';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    const problem = await onPay(method, note.trim() || undefined, method === 'cash' ? cash : undefined);
    if (problem) { setError(problem); setSubmitting(false); }
  };

  return (
    <Modal isOpen onClose={submitting ? () => {} : onClose} title="Payment">
      <form style={{ minWidth: '320px' }} onSubmit={submit}>
        <div style={{ textAlign: 'center', marginBottom: padOpen ? '8px' : '20px' }}>
          <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>Total Due</div>
          <div style={{ fontSize: padOpen ? '1.7rem' : '2.5rem', fontWeight: 700, fontFamily: 'monospace', color: 'var(--accent)' }}>{currencySymbol}{total.toFixed(2)}</div>
        </div>
        <div style={{ display: 'flex', gap: '8px', marginBottom: padOpen ? '8px' : '16px' }} role="group" aria-label="Payment method">
          {METHODS.map((o) => (
            <button key={o.value} type="button" aria-pressed={method === o.value} className={`btn ${method === o.value ? 'btn-primary' : 'btn-ghost'}`}
              style={{ flex: 1, fontSize: '0.8rem' }} onClick={() => setMethod(o.value)}>{o.label}</button>
          ))}
        </div>
        {byMachine && (
          <p style={{ padding: '10px 12px', marginBottom: '16px', borderRadius: '8px', background: 'rgba(255,200,87,0.15)', border: '1px solid rgba(255,200,87,0.4)', fontSize: '0.85rem' }}>
            Take {currencySymbol}{total.toFixed(2)} on the card machine first. Confirm here only when it says approved.
          </p>
        )}
        {method === 'cash' && (
          <div style={{ marginBottom: '16px' }}>
            <label htmlFor="tendered" style={{ fontSize: '0.85rem', display: 'block', marginBottom: '6px' }}>Cash given</label>
            <input id="tendered" type="text" inputMode="none" autoComplete="off" value={tendered} onClick={() => { if (!padOpen) { setPadOpen(true); setTendered(''); } }} autoFocus onFocus={(e) => e.target.select()}
              onChange={(e) => setTendered(cleanNumber(e.target.value, 2))} style={{ ...field, fontFamily: 'monospace', fontSize: '1.2rem', textAlign: 'right' }} />
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '6px', marginTop: '8px' }}>
              <button type="button" className="btn btn-ghost" style={{ fontSize: '0.8rem', padding: '8px' }} onClick={() => setTendered(total.toFixed(2))}>Exact</button>
              {[5, 10, 20, 50].map((v) => (
                <button key={v} type="button" className="btn btn-ghost" style={{ fontSize: '0.8rem', padding: '8px' }} onClick={() => setTendered(String(v))}>{currencySymbol}{v}</button>
              ))}
            </div>
            <div style={{ textAlign: 'right', marginTop: '8px', fontSize: '1.1rem', fontWeight: 700, color: change < 0 ? 'var(--error)' : 'var(--accent)' }}>
              {change < 0 ? `${currencySymbol}${(-change).toFixed(2)} short` : `Change ${currencySymbol}${change.toFixed(2)}`}
            </div>
            {padOpen && <NumPad value={tendered} onChange={setTendered} decimals={2} label="Cash keypad" />}
          </div>
        )}
        {!(padOpen && method === 'cash') && <>
        <label htmlFor="pay-note" style={{ fontSize: '0.85rem', display: 'block', marginBottom: '6px' }}>Note (optional)</label>
        <input id="pay-note" type="text" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} style={{ ...field, marginBottom: '16px' }} />
        </>}
        {error && <p role="alert" style={{ color: 'var(--error)', marginBottom: '12px' }}>{error}</p>}
        <div className="modal-actions">
        <button type="submit" className="btn btn-primary" style={{ width: '100%', padding: '14px', fontSize: '1.1rem' }} disabled={submitting || (method === 'cash' && change < 0)}>
          {submitting ? 'Saving…' : `Confirm Payment ${currencySymbol}${total.toFixed(2)}`}
        </button>
        </div>
      </form>
    </Modal>
  );
}
