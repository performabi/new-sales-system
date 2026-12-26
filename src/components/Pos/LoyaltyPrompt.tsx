import { useState } from 'react';
import Modal from '../UI/Modal';
import NumPad from './NumPad';

export default function LoyaltyPrompt({ onClose, onFind }: { onClose: () => void; onFind: (code: string) => Promise<boolean> }) {
  const [code, setCode] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'missing'>('idle');
  return (
    <Modal isOpen onClose={onClose} title="Loyalty Card">
      <form onSubmit={async (e) => { e.preventDefault(); if (!code.trim()) return; setState('busy'); if (await onFind(code.trim())) onClose(); else { setState('missing'); setCode(''); } }}>
        <label className="form-label" htmlFor="loyalty-code">Scan the card, or type its number</label>
        <input id="loyalty-code" style={{ width: '100%' }} className="form-input" autoFocus autoComplete="off" inputMode="none" value={code} onChange={(e) => setCode(e.target.value)} />
        <NumPad value={code} onChange={(v) => { setCode(v); setState('idle'); }} extra={['LC-', '-']} label="Card number keypad" />
        {state === 'missing' && <p role="alert" style={{ color: 'var(--error)', marginTop: '8px' }}>Card not found</p>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' }}>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={!code.trim() || state === 'busy'}>Add Card</button>
        </div>
      </form>
    </Modal>
  );
}
