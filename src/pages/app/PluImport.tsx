import { useState } from 'react';
import Modal from '../../components/UI/Modal';
import { apiFetch } from '../../lib/api';
import { parseCsv } from '../../lib/csv';

const COLUMNS = ['number', 'name', 'category', 'price', 'by weight', 'vat', 'barcode', 'allergens'];
const TEMPLATE = `${COLUMNS.join(',')}\n101,Ribeye Steak,Beef,28.99,yes,zero,,\n102,"Pork Sausages, pack of 6",Sausages,4.50,no,zero,5012345678900,gluten;sulphites\n103,Hot Steak Pie,Pies,4.20,no,standard,,gluten;milk;egg\n`;
const FIELD: Record<string, string> = { number: 'plu_number', 'plu number': 'plu_number', plu: 'plu_number', name: 'name', product: 'name', category: 'category', price: 'price', 'by weight': 'by_weight', weight: 'by_weight', scale: 'by_weight', vat: 'vat', barcode: 'barcode', ean: 'barcode', allergens: 'allergens' };

/** Adds or updates many products at once. Matches on product number. */
export default function PluImport({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState<Array<Record<string, unknown>> | null>(null);
  const [report, setReport] = useState<{ ok: number; problems: Array<{ row: number; error: string }> } | null>(null);
  const [result, setResult] = useState<{ added: number; updated: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const send = async (all: Array<Record<string, unknown>>, check: boolean) => {
    const sum = { ok: 0, added: 0, updated: 0, problems: [] as Array<{ row: number; error: string }> };
    for (let i = 0; i < all.length; i += 500) {
      const r = await apiFetch('/api/plu/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: all.slice(i, i + 500), check }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'The import failed');
      sum.ok += j.ok || 0; sum.added += j.added || 0; sum.updated += j.updated || 0; sum.problems.push(...j.problems);
    }
    return sum;
  };

  const pick = async (file?: File) => {
    setError(null); setReport(null); setRows(null);
    if (!file) return;
    const lines = parseCsv(await file.text());
    const head = (lines[0] || []).map((h) => FIELD[h.trim().toLowerCase()]);
    for (const need of ['plu_number', 'name', 'price']) if (!head.includes(need)) return setError(`The first row needs these headings: ${COLUMNS.join(', ')}`);
    const parsed = lines.slice(1).map((l, i) => ({ row: i + 2, ...Object.fromEntries(head.map((h, c) => [h, l[c] ?? '']).filter(([h]) => h)) })).filter((r: any) => r.plu_number || r.name);
    if (!parsed.length) return setError('There are no products in that file');
    setBusy(true);
    try { setReport(await send(parsed, true)); setRows(parsed); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const go = async () => {
    if (!rows) return;
    setBusy(true); setError(null);
    try { setResult(await send(rows, false)); onDone(); } catch (e) { setError((e as Error).message); onDone(); } finally { setBusy(false); }
  };

  return (
    <Modal isOpen onClose={busy ? () => {} : onClose} title="Import Products">
      {result ? (
        <div style={{ textAlign: 'center' }}><p style={{ marginBottom: '16px' }}>{result.added} added and {result.updated} updated.</p><button className="btn btn-primary" onClick={onClose}>Done</button></div>
      ) : (
        <div style={{ display: 'grid', gap: '14px' }}>
          <p>In Excel or Google Sheets, save the product list as CSV. The first row must hold the headings. A product number that already exists is updated.</p>
          <a className="btn btn-ghost" style={{ justifySelf: 'start' }} download="products-template.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`}>Download Template</a>
          <input type="file" accept=".csv,text/csv" aria-label="CSV file" disabled={busy} onChange={(e) => void pick(e.target.files?.[0])} />
          {busy && <p role="status">Checking…</p>}
          {error && <p role="alert" style={{ color: 'var(--error)' }}>{error}</p>}
          {report && <>
            <p role="status"><strong>{report.ok} products are ready.</strong>{report.problems.length > 0 && ` ${report.problems.length} rows will be skipped:`}</p>
            {report.problems.length > 0 && <ul style={{ maxHeight: '180px', overflowY: 'auto', paddingLeft: '20px', fontSize: '0.88rem' }}>{report.problems.slice(0, 100).map((p) => <li key={`${p.row}-${p.error}`}>Row {p.row}. {p.error}</li>)}</ul>}
            <button className="btn btn-primary" disabled={busy || !report.ok} onClick={go}>Import {report.ok} Products</button>
          </>}
        </div>
      )}
    </Modal>
  );
}
