import { useEffect, useState } from 'react';
import Modal from '../UI/Modal';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../store/appStore';
import { emphasise, missingAllergens, NO_LABEL, type ProductLabel } from '../../lib/labelDesign';
import type { Plu } from '../../types';

/** What the pack label of one product says, beyond its name and price. */
export default function ProductLabelModal({ plu, onClose }: { plu: Plu; onClose: () => void }) {
  const addToast = useAppStore((s) => s.addToast);
  const [f, setF] = useState<ProductLabel | null>(null);
  const [days, setDays] = useState('');
  useEffect(() => {
    void apiFetch('/api/settings/labels').then(async (r) => {
      const j = await r.json();
      if (!r.ok) return addToast('error', j.error || 'Label details could not be loaded');
      const v: ProductLabel = { ...NO_LABEL, ...(j.products?.[plu.plu_id] || {}) };
      setF(v); setDays(v.use_by_days == null ? '' : String(v.use_by_days));
    });
  }, [plu.plu_id, addToast]);
  const missing = f?.ingredients.trim() ? missingAllergens(plu.allergens, f.ingredients) : [];
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await apiFetch('/api/settings/labels/product', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...f, use_by_days: days, plu_id: plu.plu_id }) });
    if (!r.ok) return addToast('error', (await r.json()).error || 'Not saved');
    addToast('success', 'Label details saved'); onClose();
  };
  const field = (label: string, key: 'storage' | 'origin', hint: string) => (
    <label><span className="form-label">{label}</span><input className="form-input" style={{ width: '100%' }} maxLength={80} placeholder={hint} value={f![key]} onChange={(e) => setF({ ...f!, [key]: e.target.value })} /></label>
  );
  return (
    <Modal isOpen onClose={onClose} title={`Pack label: ${plu.name}`}>
      {!f ? <div className="spinner" /> : (
        <form onSubmit={save} style={{ display: 'grid', gap: '12px', minWidth: 'min(420px, 80vw)' }}>
          <label><span className="form-label">Ingredients (leave empty for a plain cut of meat)</span>
            <textarea className="form-input" style={{ width: '100%' }} rows={4} maxLength={1000} placeholder="Pork (85%), water, rusk (wheat flour, salt), seasoning (sulphites)" value={f.ingredients} onChange={(e) => setF({ ...f, ingredients: e.target.value })} /></label>
          {f.ingredients.trim() && <p style={{ fontSize: '0.85rem' }}>On the label: {emphasise(f.ingredients).map((p, i) => (p.allergen ? <strong key={i}>{p.text.toUpperCase()}</strong> : <span key={i}>{p.text}</span>))}</p>}
          {missing.length > 0 && <p role="alert" style={{ color: '#ffc857', fontSize: '0.85rem' }}>This product is marked as containing {missing.join(', ')}, but the ingredients do not name it. The label will not print until they match.</p>}
          <label><span className="form-label">Use by: days after packing</span><input className="form-input" style={{ width: '120px' }} type="number" min={0} max={365} value={days} onChange={(e) => setDays(e.target.value)} /></label>
          {field('Storage', 'storage', 'Keep refrigerated below 5°C')}
          {field('Origin', 'origin', 'Born, reared and slaughtered in the UK')}
          <div className="modal-actions" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary">Save</button>
          </div>
        </form>
      )}
    </Modal>
  );
}
