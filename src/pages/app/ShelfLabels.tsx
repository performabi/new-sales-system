import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAppStore } from '../../store/appStore';
import { apiFetch } from '../../lib/api';
import { useLabels } from '../../components/Labels/useLabels';
import { printHtml } from '../../lib/printHtml';
import { TICKET_SIZES, ticketsPage, type Ticket } from '../../lib/tickets';
import type { LabelDesign } from '../../lib/labelDesign';
import type { Plu } from '../../types';

const BADGES = ['', 'Offer', 'New', 'Local', 'Fresh today', 'Butcher’s choice'];

/** A small PNG of the company logo: big enough to print sharply, small enough to store. */
async function readLogo(file: File): Promise<string> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 320 / bmp.width, 120 / bmp.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale)); canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}

export default function ShelfLabels() {
  const { plusItems, fetchPlus, pluCategories, fetchPluCategories, stores, fetchStores, addToast } = useAppStore();
  const asked = useLocation().state as { pluIds?: string[]; storeId?: string } | null; // sent from the PLU or inventory screen
  const [storeId, setStoreId] = useState(asked?.storeId || '');
  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [sizeId, setSizeId] = useState(TICKET_SIZES[0].id);
  const [badge, setBadge] = useState('');
  const [copies, setCopies] = useState(1);
  const [chosen, setChosen] = useState<Set<string>>(new Set(asked?.pluIds || []));
  const [saving, setSaving] = useState(false);
  useEffect(() => { void fetchPlus(); void fetchPluCategories(); void fetchStores(); }, [fetchPlus, fetchPluCategories, fetchStores]);
  const store = stores.find((s) => s.store_id === storeId) ?? stores[0];
  const { labels, setLabels, loaded } = useLabels(''); // one design for the company; changing store must not undo edits

  const d = labels.design;
  const set = <K extends keyof LabelDesign>(key: K, value: LabelDesign[K]) => setLabels((l) => ({ ...l, design: { ...l.design, [key]: value } }));

  // The same price the till of that store charges
  const priceOf = (p: Plu) => {
    const own = store?.store_number ? Number(p[`store_${store.store_number}` as keyof Plu]) : 0;
    return own > 0 ? own : Number(p.headoffice_price) || 0;
  };
  const shown = useMemo(() => plusItems.filter((p) => (category === 'all' || p.category_id === category) && (!search.trim() || `${p.plu_number} ${p.name}`.toLowerCase().includes(search.trim().toLowerCase()))), [plusItems, category, search]);
  const picked = plusItems.filter((p) => chosen.has(p.plu_id));
  const unpriced = picked.filter((p) => priceOf(p) <= 0);
  const ticket = (p: Plu): Ticket => ({ name: p.name, plu_number: p.plu_number, price: priceOf(p), by_weight: p.uses_scale, allergens: p.allergens || [], ean: p.ean });
  const size = TICKET_SIZES.find((s) => s.id === sizeId)!;
  const tickets = picked.filter((p) => priceOf(p) > 0).flatMap((p) => Array.from({ length: copies }, () => ticket(p)));
  const example = tickets[0] ?? { name: 'Cumberland sausages', plu_number: '001', price: 9.5, by_weight: true, allergens: ['gluten', 'sulphites'], ean: null };
  // The preview is one card of the chosen size, drawn by the same code that prints
  const preview = ticketsPage([example], { ...size, sheet: [size.w, size.h + 0.5], cols: 1, rows: 1, top: 0, left: 0 }, d, store?.name || '', badge);
  const pxW = size.w * 3.78; const zoom = Math.min(1, 320 / pxW);

  const toggle = (id: string) => setChosen((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const saveDesign = async () => {
    setSaving(true);
    const r = await apiFetch('/api/settings/labels', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
    setSaving(false);
    addToast(r.ok ? 'success' : 'error', r.ok ? 'Design saved for all stores' : (await r.json()).error || 'Not saved');
  };
  const check = (key: 'show_number' | 'show_allergens' | 'show_barcode', label: string) => (
    <label style={{ display: 'flex', gap: '8px' }}><input type="checkbox" checked={d[key]} onChange={(e) => set(key, e.target.checked)} />{label}</label>
  );

  return (
    <div className="page-content">
      <div className="page-header">
        <div><h1>Shelf Labels</h1><p style={{ color: 'var(--text-muted)' }}>Price tickets for the counter and shelves, with each store’s own prices.</p></div>
        <button className="btn btn-primary" disabled={!tickets.length} onClick={() => void printHtml(ticketsPage(tickets, size, d, store?.name || '', badge))}>Print {tickets.length || ''} {tickets.length === 1 ? 'Label' : 'Labels'}</button>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '20px', alignItems: 'flex-start' }}>
        <section className="card" style={{ flex: '1 1 380px', minWidth: 0, padding: '16px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
            <select aria-label="Store" className="form-select" style={{ flex: '1 1 160px' }} value={store?.store_id || ''} onChange={(e) => setStoreId(e.target.value)}>{stores.map((s) => <option key={s.store_id} value={s.store_id}>{s.name}</option>)}</select>
            <select aria-label="Category" className="form-select" style={{ flex: '1 1 140px' }} value={category} onChange={(e) => setCategory(e.target.value)}><option value="all">All categories</option>{pluCategories.map((c) => <option key={c.category_id} value={c.category_id}>{c.name}</option>)}</select>
            <input aria-label="Search products" className="form-input" style={{ flex: '1 1 140px' }} placeholder="Search…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap' }}>
            <button className="btn btn-ghost btn-sm" onClick={() => setChosen((c) => new Set([...c, ...shown.map((p) => p.plu_id)]))}>Select all {shown.length}</button>
            <button className="btn btn-ghost btn-sm" disabled={!chosen.size} onClick={() => setChosen(new Set())}>Clear</button>
            <span style={{ color: 'var(--text-muted)' }}>{picked.length} selected</span>
          </div>
          {unpriced.length > 0 && <p role="alert" style={{ color: '#ffc857', marginBottom: '8px' }}>No price set, so not printed: {unpriced.map((p) => p.name).join(', ')}</p>}
          <div style={{ maxHeight: '460px', overflowY: 'auto' }}>
            {shown.map((p) => (
              <label key={p.plu_id} style={{ display: 'flex', gap: '10px', padding: '8px 4px', borderBottom: '1px solid var(--border-medium)', cursor: 'pointer' }}>
                <input type="checkbox" checked={chosen.has(p.plu_id)} onChange={() => toggle(p.plu_id)} />
                <span style={{ flex: 1 }}>{p.plu_number} · {p.name}</span>
                <strong>£{priceOf(p).toFixed(2)}{p.uses_scale ? ' /kg' : ''}</strong>
              </label>
            ))}
            {!shown.length && <p style={{ color: 'var(--text-muted)' }}>No products match.</p>}
          </div>
        </section>

        <section className="card" style={{ flex: '1 1 340px', minWidth: 0, padding: '16px', display: 'grid', gap: '12px' }}>
          <label><span className="form-label">Size</span><select className="form-select" style={{ width: '100%' }} value={sizeId} onChange={(e) => setSizeId(e.target.value)}>{TICKET_SIZES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <div style={{ display: 'flex', gap: '8px' }}>
            <label style={{ flex: 1 }}><span className="form-label">Banner</span><select className="form-select" style={{ width: '100%' }} value={badge} onChange={(e) => setBadge(e.target.value)}>{BADGES.map((b) => <option key={b} value={b}>{b || 'None'}</option>)}</select></label>
            <label><span className="form-label">Copies each</span><input className="form-input" style={{ width: '90px' }} type="number" min={1} max={20} value={copies} onChange={(e) => setCopies(Math.max(1, Math.min(20, Math.floor(Number(e.target.value)) || 1)))} /></label>
          </div>
          <div style={{ width: pxW * zoom, height: size.h * 3.78 * zoom, margin: '0 auto', background: '#fff', overflow: 'hidden' }}>
            <iframe title="Label preview" srcDoc={preview} scrolling="no" style={{ width: pxW, height: size.h * 3.78, border: 0, transform: `scale(${zoom})`, transformOrigin: 'top left' }} />
          </div>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>In the print window choose 100% scale (not “fit to page”). For A4 sheets, cut along the faint lines.</p>

          <fieldset disabled={!loaded} style={{ border: '1px solid var(--border-medium)', borderRadius: '8px', padding: '12px', display: 'grid', gap: '10px', minWidth: 0 }}>
            <legend className="form-label" style={{ padding: '0 6px' }}>Your branding</legend>
            {!loaded && <div className="spinner" />}
            <label><span className="form-label">Logo (PNG or JPG)</span><input type="file" accept="image/png,image/jpeg" onChange={async (e) => { const file = e.target.files?.[0]; e.target.value = ''; if (!file) return; if (file.size > 5_000_000) return addToast('error', 'Choose a picture under 5 MB'); try { set('logo', await readLogo(file)); } catch { addToast('error', 'That file is not a picture this can read'); } }} /></label>
            {d.logo && <button type="button" className="btn btn-ghost btn-sm" style={{ justifySelf: 'start' }} onClick={() => set('logo', '')}>Remove logo</button>}
            <label><span className="form-label">Header line (store name if empty)</span><input className="form-input" style={{ width: '100%' }} maxLength={60} value={d.tagline} onChange={(e) => set('tagline', e.target.value)} /></label>
            <label><span className="form-label">Small print</span><input className="form-input" style={{ width: '100%' }} maxLength={90} placeholder="Ask us about cutting to order" value={d.note} onChange={(e) => set('note', e.target.value)} /></label>
            <label style={{ display: 'flex', gap: '8px', alignItems: 'center' }}><input type="color" value={d.accent} onChange={(e) => set('accent', e.target.value)} />Header colour</label>
            {check('show_allergens', 'Show allergens')}
            {check('show_number', 'Show PLU number')}
            {check('show_barcode', 'Show barcode on the larger sizes')}
          </fieldset>

          <fieldset disabled={!loaded} style={{ border: '1px solid var(--border-medium)', borderRadius: '8px', padding: '12px', display: 'grid', gap: '10px', minWidth: 0 }}>
            <legend className="form-label" style={{ padding: '0 6px' }}>Scale price labels at the till</legend>
            <label><span className="form-label">Print on</span><select className="form-select" style={{ width: '100%' }} value={d.pack_printer} onChange={(e) => set('pack_printer', e.target.value as 'label' | 'receipt')}><option value="label">A label printer (print window)</option><option value="receipt">The receipt printer</option></select></label>
            {d.pack_printer === 'label' && <div style={{ display: 'flex', gap: '8px' }}>
              <label><span className="form-label">Width mm</span><input className="form-input" style={{ width: '90px' }} type="number" min={40} max={110} value={d.pack_width || ''} onChange={(e) => set('pack_width', Number(e.target.value))} /></label>
              <label><span className="form-label">Height mm</span><input className="form-input" style={{ width: '90px' }} type="number" min={30} max={160} value={d.pack_height || ''} onChange={(e) => set('pack_height', Number(e.target.value))} /></label>
            </div>}
          </fieldset>
          <button className="btn btn-primary" disabled={saving || !loaded} onClick={saveDesign}>{saving ? 'Saving…' : 'Save Design'}</button>
        </section>
      </div>
    </div>
  );
}
