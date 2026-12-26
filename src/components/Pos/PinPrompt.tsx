import { useState } from 'react';
import Modal from '../UI/Modal';
import PinPad from './PinPad';
import { apiFetch } from '../../lib/api';

interface PinResult {
  user_id: string;
  full_name: string;
  role: string;
}

interface PinPromptProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (user: PinResult, pin: string) => void;
  title?: string;
}

export default function PinPrompt({ isOpen, onClose, onSuccess, title }: PinPromptProps) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    if (pin.length < 4 || pin.length > 8) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await apiFetch('/api/pos/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Invalid PIN');
        setPin('');
        setSubmitting(false);
        return;
      }
      const submittedPin = pin;
      setPin('');
      setSubmitting(false);
      onSuccess(data.user, submittedPin);
    } catch {
      setError('Network error');
      setSubmitting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={title || 'Enter Staff PIN'}>
      <div style={{ textAlign: 'center' }}>
        <PinPad value={pin} onChange={(v) => { setPin(v); setError(''); }} />

        {error && (
          <div style={{ color: 'var(--error)', fontSize: '0.85rem', marginBottom: '12px' }}>{error}</div>
        )}

        <button
          className="btn btn-primary"
          style={{ marginTop: '20px', width: '100%', maxWidth: '260px' }}
          onClick={handleSubmit}
          disabled={pin.length < 4 || submitting}
        >
          {submitting ? 'Verifying…' : 'Confirm'}
        </button>
      </div>
    </Modal>
  );
}
