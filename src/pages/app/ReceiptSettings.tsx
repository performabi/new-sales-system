import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../store/appStore';
import ReceiptPaper from '../../components/Pos/ReceiptPaper';
import { buildReceiptLines } from '../../devices/escpos';
import { printHtml } from '../../lib/printHtml';
import { receiptPage } from '../../lib/tickets';
import { EMPTY_DESIGN, IMAGE_MAX_H, IMAGE_MAX_W, LINES_MAX, TEXT_MAX, toDots, type ReceiptDesign, type ReceiptImage } from '../../lib/receiptDesign';

const SAMPLE = { transaction_id: 'a1b2c3d4', served_by: 'Sam', vat_total: 0, total_amount: 12.5, payment_method: 'cash', cash_given: 20, change_due: 7.5, sale_items: [{ plu_name: 'Pork sausages', quantity: 1, total_price: 4.5 }, { plu_name: 'Rump steak', quantity: 0.5, unit_price: 16, total_price: 8 }] };

async function readPicture(file: File): Promise<ReceiptImage> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, IMAGE_MAX_W / bmp.width, IMAGE_MAX_H / bmp.height);
  const w = Math.max(8, Math.floor((bmp.width * scale) / 8) * 8);
  const h = Math.max(1, Math.min(IMAGE_MAX_H, Math.round((bmp.height * w) / bmp.width)));
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d')!;
  g.drawImage(bmp, 0, 0, w, h);
  const pixels = g.getImageData(0, 0, w, h);
  const bits = toDots(pixels.data, w, h);
  g.putImageData(pixels, 0, 0);
  return { w, h, bits: btoa(String.fromCharCode(...bits)), data: canvas.toDataURL('image/png') };
}

/** What each store prints above and below its sales. */
export default function ReceiptSettings() {
  const { stores, fetchStores, addToast } = useAppStore();
  const [storeId, setStoreId] = useState('');
  const [store, setStore] = useState<any>(null);
  const [f, setF] = useState<ReceiptDesign | null>(null);
  const [allStores, setAllStores] = useState(false);
  const [saving, setSaving] = useState(false);
  const [columns, setColumns] = useState(48);
  useEffect(() => { void fetchStores(); }, [fetchStores]);
  const chosen = storeId || stores[0]?.store_id || '';
  useEffect(() => {
    if (!chosen) return;
    let stale = false;
    setF(null);
    void apiFetch(`/api/settings/receipt?store_id=${encodeURIComponent(chosen)}`).then(async (r) => {
      const j = await r.json();
      if (stale) return;
      if (!r.ok) return addToast('error', j.error || 'The receipt could not be loaded');
      setStore(j);
      setF({ header_text: j.header_text || '', footer_text: j.footer_text || '', header_image: j.header_image || null, footer_image: j.footer_image || null, show_server: j.show_server !== false, show_items: j.show_items !== false, auto_print: j.auto_print === true });
    });
    return () => { stale = true; };
  }, [chosen, addToast]);

  const pick = async (key: 'header_image' | 'footer_image', input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 5_000_000) return addToast('error', 'Choose a picture under 5 MB');
    try { const image = await readPicture(file); setF((d) => ({ ...(d ?? EMPTY_DESIGN), [key]: image })); } catch { addToast('error', 'That file is not a picture this can read'); }
  };
  const save = async () => {
    setSaving(true);
    const r = await apiFetch('/api/settings/receipt', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...f, store_id: chosen, all_stores: allStores }) });
    setSaving(false);
    addToast(r.ok ? 'success' : 'error', r.ok ? 'Saved. Tills pick this up within a few minutes.' : (await r.json()).error || 'Not saved');
  };

  const part = (title: string, textKey: 'header_text' | 'footer_text', imageKey: 'header_image' | 'footer_image', hint: string) => f && (
    <fieldset style={{ border: '1px solid var(--border-medium)', borderRadius: '8px', padding: '12px', display: 'grid', gap: '10px', minWidth: 0 }}>
      <legend className="form-label" style={{ padding: '0 6px' }}>{title}</legend>
      <label><span className="form-label">{title} text</span><textarea className="form-input" style={{ width: '100%' }} rows={3} maxLength={TEXT_MAX} placeholder={hint} value={f[textKey]} onChange={(e) => setF({ ...f, [textKey]: e.target.value.split('\n').slice(0, LINES_MAX).join('\n') })} /></label>
      <label><span className="form-label">{title} picture (PNG or JPG)</span><input type="file" accept="image/png,image/jpeg" onChange={(e) => void pick(imageKey, e.target)} /></label>
      {f[imageKey] && <button type="button" className="btn btn-ghost btn-sm" style={{ justifySelf: 'start' }} onClick={() => setF({ ...f, [imageKey]: null })}>Remove {title.toLowerCase()} picture</button>}
    </fieldset>
  );

  return (
    <div className="page-content">
      <div className="page-header"><div><h1>Receipt</h1><p style={{ color: 'var(--text-muted)' }}>Add your logo and messages to the top and bottom of each receipt. Pictures print in black and white, so simple logos look best.</p></div></div>
      <label style={{ display: 'block', maxWidth: '320px', marginBottom: '16px' }}><span className="form-label">Store</span>
        <select className="form-select" style={{ width: '100%' }} value={chosen} onChange={(e) => setStoreId(e.target.value)}>{stores.map((s) => <option key={s.store_id} value={s.store_id}>{s.name}</option>)}</select></label>
      {!f && chosen && <div className="spinner" />}
      {f && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '24px', alignItems: 'flex-start' }}>
          <div className="card" style={{ flex: '1 1 340px', minWidth: 0, maxWidth: '520px', padding: '20px', display: 'grid', gap: '16px' }}>
            {part('Header', 'header_text', 'header_image', 'Family butchers since 1985')}
            {part('Footer', 'footer_text', 'footer_image', 'Thank you! See you soon.')}
            {([['show_server', 'Print who served'], ['show_items', 'Print the number of items'], ['auto_print', 'Print every receipt automatically after payment']] as const).map(([key, label]) => (
              <label key={key} style={{ display: 'flex', gap: '10px' }}><input type="checkbox" checked={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.checked })} />{label}</label>
            ))}
            <label style={{ display: 'flex', gap: '10px' }}><input type="checkbox" checked={allStores} onChange={(e) => setAllStores(e.target.checked)} />Use this for all stores</label>
            <button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save Receipt'}</button>
          </div>
          <div><h3 style={{ marginBottom: '8px', textAlign: 'center' }}>Preview</h3>
            <select aria-label="Paper width" className="form-select" style={{ width: '100%', marginBottom: '8px' }} value={columns} onChange={(e) => setColumns(Number(e.target.value))}><option value={48}>80 mm paper</option><option value={32}>58 mm paper</option></select>
            <ReceiptPaper columns={columns} lines={buildReceiptLines(SAMPLE, { ...store, ...f })} />
            <button type="button" className="btn btn-ghost btn-sm" style={{ width: '100%', marginTop: '8px' }} onClick={() => void printHtml(receiptPage(buildReceiptLines(SAMPLE, { ...store, ...f }, '£', true), columns))}>Print a Sample</button></div>
        </div>
      )}
    </div>
  );
}
