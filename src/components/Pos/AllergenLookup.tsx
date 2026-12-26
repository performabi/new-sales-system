import { useState } from 'react';
import Modal from '../UI/Modal';
import type { Plu } from '../../types';

/** Answers "does this contain...?" from what head office recorded, and never guesses. */
export default function AllergenLookup({ items, onClose }: { items: Plu[]; onClose: () => void }) {
  const [q, setQ] = useState('');
  const found = items.filter((p) => `${p.name} ${p.plu_number} ${(p.allergens || []).join(' ')}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 60);
  return (
    <Modal isOpen onClose={onClose} title="Allergens">
      <input className="form-input" style={{ width: '100%' }} autoFocus placeholder="Search a product or an allergen" aria-label="Search a product or an allergen" value={q} onChange={(e) => setQ(e.target.value)} />
      <p style={{ margin: '10px 0', fontSize: '0.85rem', color: 'var(--text-muted)' }}>"None recorded" means nobody has listed any allergens. It does not mean the product is safe. If unsure, check the packaging or ask a manager.</p>
      <div style={{ maxHeight: '50vh', overflowY: 'auto' }}>
        {found.map((p) => (
          <div key={p.plu_id} style={{ display: 'flex', justifyContent: 'space-between', gap: '16px', padding: '8px 0', borderBottom: '1px solid var(--border-light)' }}>
            <span>{p.name}</span>
            {p.allergens?.length ? <strong style={{ textAlign: 'right', textTransform: 'capitalize' }}>{p.allergens.join(', ')}</strong> : <span style={{ color: 'var(--text-muted)' }}>None recorded</span>}
          </div>
        ))}
        {!found.length && <p>No products match.</p>}
      </div>
    </Modal>
  );
}
