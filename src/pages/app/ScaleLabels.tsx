import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { formatCurrency } from '../../lib/formatCurrency';
import { labelFormatProblem, labelLine, readLabel, sameProductNumber, type LabelFormat } from '../../lib/scaleLabel';
import { useAppStore } from '../../store/appStore';

const COMMON = [['2XIIIIIVVVVVC', '5-digit product, 5-digit value'], ['2XIIIIIXVVVVC', '5-digit product, 4-digit value'], ['2IIIIIIVVVVVC', '6-digit product, 5-digit value'], ['2XIIIIVVVVVVC', '4-digit product, 6-digit value']];

/** Teaches the till to read the barcode a counter scale prints on a pack. */
export default function ScaleLabels() {
  const { plusItems, fetchPlus, addToast } = useAppStore();
  const [f, setF] = useState<LabelFormat | null>(null);
  const [code, setCode] = useState(''); const [saving, setSaving] = useState(false);
  useEffect(() => { void fetchPlus(); void apiFetch('/api/settings/scale-label').then(async (r) => { if (r.ok) setF(await r.json()); }); }, [fetchPlus]);
  if (!f) return <div className="page-content"><div className="spinner" /></div>;
  const problem = labelFormatProblem(f.pattern);
  let answer = '';
  if (/^\d{13}$/.test(code) && !problem) {
    const l = readLabel(code, { ...f, enabled: true });
    if (!l) answer = 'This barcode does not fit the pattern, or its last digit is wrong.';
    else {
      const p = plusItems.find((x) => sameProductNumber(x.plu_number, l.item));
      const amount = f.value === 'price' ? formatCurrency(l.value / 100) : `${(l.value / 1000).toFixed(3)} kg`;
      if (!p) answer = `Product number ${l.item}, ${amount}. You have no product with that number.`;
      else { const line = labelLine(l, f, Number(p.headoffice_price ?? 0), !!p.uses_scale); answer = 'error' in line ? `${p.name}: ${line.error}` : `${p.name}, ${line.quantity} kg, ${formatCurrency(line.line_total ?? line.quantity * Number(p.headoffice_price ?? 0))}`; }
    }
  } else if (code) answer = 'A scale label has 13 digits.';
  const save = async () => {
    setSaving(true);
    const r = await apiFetch('/api/settings/scale-label', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(f) });
    setSaving(false); addToast(r.ok ? 'success' : 'error', r.ok ? 'Saved. Tills pick this up within a few minutes.' : (await r.json()).error || 'Not saved');
  };
  return (
    <div className="page-content">
      <div className="page-header"><div><h1>Scale Labels</h1><p style={{ color: 'var(--text-muted)' }}>For packs weighed and labelled at the counter. The till reads the product and price from the barcode.</p></div></div>
      <div className="card" style={{ maxWidth: '640px', padding: '24px', display: 'grid', gap: '18px' }}>
        <label style={{ display: 'flex', gap: '10px', fontWeight: 600 }}><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />Read scale labels at the till</label>
        <label><span className="form-label">What the label holds</span><select className="form-input" style={{ width: '100%' }} value={f.value} onChange={(e) => setF({ ...f, value: e.target.value as LabelFormat['value'] })}><option value="price">The price (most common in the UK)</option><option value="weight">The weight in grams</option></select></label>
        <label><span className="form-label">Common patterns</span><select className="form-input" style={{ width: '100%' }} value={COMMON.some((c) => c[0] === f.pattern) ? f.pattern : ''} onChange={(e) => e.target.value && setF({ ...f, pattern: e.target.value })}><option value="">Your own pattern</option>{COMMON.map(([p, t]) => <option key={p} value={p}>{t}</option>)}</select></label>
        <label><span className="form-label">Pattern</span><input className="form-input" style={{ width: '100%', fontFamily: 'monospace', fontSize: '1.2rem', letterSpacing: '4px' }} maxLength={13} value={f.pattern} onChange={(e) => setF({ ...f, pattern: e.target.value.toUpperCase() })} />
          <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>I is the product number, V the price or weight, X is ignored, C is the check digit.</span></label>
        {problem && <p role="alert" style={{ color: 'var(--error)' }}>{problem}</p>}
        <label><span className="form-label">Test it: scan a real label here</span><input className="form-input" style={{ width: '100%', fontFamily: 'monospace' }} inputMode="numeric" maxLength={13} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></label>
        {answer && <p role="status" style={{ fontWeight: 600 }}>{answer}</p>}
        <button className="btn btn-primary" disabled={!!problem || saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  );
}
