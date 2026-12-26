import { useState } from 'react';
import Modal from '../UI/Modal';
import NumPad from './NumPad';
import { useDevices } from '../../devices/useDevices';
import { deviceManager } from '../../devices/DeviceManager';
import { cleanNumber, qtyPriceTotal, round3 } from '../../lib/math';
import type { Plu } from '../../types';

interface WeightModalProps {
  plu: Plu;
  pricePerKg: number;
  currencySymbol: string;
  onConfirm: (kg: number) => void;
  onCancel: () => void;
  /** Prints a price label for this weight. Returns what went wrong, if anything. */
  onPrintLabel: (kg: number) => Promise<string | null>;
}

/** Mounted only while weighing, so nothing carries over from the last item. */
export default function WeightModal({ plu, pricePerKg, currencySymbol, onConfirm, onCancel, onPrintLabel }: WeightModalProps) {
  const { scale } = useDevices();
  const [manual, setManual] = useState('');
  const [problem, setProblem] = useState('');
  const scaleOn = !!deviceManager.getConfig()?.scale?.enabled;
  const [padOpen, setPadOpen] = useState(!scaleOn);

  const typed = manual.trim() !== '';
  const live = scale.link === 'connected' ? scale.weight : null;
  const kg = typed ? round3(Number(manual) || 0) : live?.stable ? live.kg : 0;
  const canConfirm = kg > 0 && kg <= 1000;

  let hint = 'Type the weight below';
  if (scaleOn) {
    if (scale.message) hint = scale.message;
    else if (scale.link === 'connecting') hint = 'Connecting to the scale…';
    else if (!live) hint = 'Scale not connected. Type the weight below.';
    else if (live.kg <= 0) hint = 'Place the item on the scale';
    else hint = live.stable ? 'Steady' : 'Settling…';
  }

  return (
    <Modal isOpen onClose={onCancel} title="Weigh Item">
      <form style={{ minWidth: '320px' }} onSubmit={(e) => { e.preventDefault(); if (canConfirm) onConfirm(kg); }}>
        <div style={{ textAlign: 'center', marginBottom: '20px' }}>
          <div style={{ fontSize: '1rem', fontWeight: 700 }}>{plu.name}</div>
          <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '4px' }}>{currencySymbol}{pricePerKg.toFixed(2)} / kg</div>
        </div>
        {scaleOn && (
          <div style={{ textAlign: 'center', marginBottom: '20px', padding: '16px', border: '1px solid var(--border-medium)', borderRadius: '12px', background: 'rgba(0,0,0,0.25)' }}>
            <div style={{ fontSize: '2.2rem', fontWeight: 700, fontFamily: 'monospace', color: live?.stable ? 'var(--accent)' : 'var(--text-muted)' }}>
              {live ? `${live.kg.toFixed(3)} kg` : '— kg'}
            </div>
          </div>
        )}
        <p role="status" style={{ textAlign: 'center', fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: '16px' }}>{hint}</p>
        <label style={{ fontSize: '0.85rem', display: 'block', marginBottom: '6px' }} htmlFor="manual-kg">Type weight (kg)</label>
        <input id="manual-kg" className="form-input" type="text" inputMode="none" autoComplete="off" placeholder="0.000" value={manual} onClick={() => setPadOpen(true)}
          autoFocus={!scaleOn} onChange={(e) => setManual(cleanNumber(e.target.value, 3))} style={{ width: '100%', fontFamily: 'monospace', fontSize: '1.2rem', textAlign: 'right' }} />
        {padOpen ? <NumPad value={manual} onChange={setManual} decimals={3} label="Weight keypad" /> : <div style={{ marginBottom: '16px' }} />}
        <div style={{ textAlign: 'center', marginBottom: '20px', fontSize: '1.6rem', fontWeight: 700, fontFamily: 'monospace' }}>
          {currencySymbol}{qtyPriceTotal(kg, pricePerKg).toFixed(2)}
        </div>
        {problem && <p role="alert" style={{ color: '#ffc857', fontSize: '0.85rem', marginBottom: '12px' }}>{problem}</p>}
        <div className="modal-actions" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn btn-ghost" disabled={!canConfirm} title="For a pack wrapped now and paid for later" onClick={async () => setProblem((await onPrintLabel(kg)) || '')}>🏷️ Print Label</button>
          <button type="submit" className="btn btn-primary" disabled={!canConfirm}>Add to Basket</button>
        </div>
      </form>
    </Modal>
  );
}
