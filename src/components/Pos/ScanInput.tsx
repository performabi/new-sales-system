import { useCallback, useEffect, useRef, useState } from 'react';
import type { Plu } from '../../types';

interface ScanInputProps {
  onPluFound: (plu: Plu) => void;
  onBarcodeLookup: (barcode: string) => Promise<Plu | null>;
  /** True while a dialog is open, so a stray scan never lands in the basket. */
  paused?: boolean;
}

export default function ScanInput({ onPluFound, onBarcodeLookup, paused }: ScanInputProps) {
  const [typed, setTyped] = useState('');
  const [searching, setSearching] = useState(false);
  const [missing, setMissing] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const latest = useRef({ onPluFound, onBarcodeLookup });
  useEffect(() => { latest.current = { onPluFound, onBarcodeLookup }; });

  const lookup = useCallback(async (code: string) => {
    setSearching(true); setMissing(null);
    try {
      const plu = await latest.current.onBarcodeLookup(code);
      if (plu) latest.current.onPluFound(plu); else setMissing(code);
    } finally { setSearching(false); }
  }, []);

  // A scanner types very fast and ends with Enter. People do not.
  useEffect(() => {
    if (paused) return;
    let buffer = ''; let last = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.target === field.current || e.ctrlKey || e.metaKey || e.altKey) return; // our own box handles itself
      const now = performance.now();
      if (now - last > 60) buffer = '';
      last = now;
      if (e.key === 'Enter') {
        if (buffer.length >= 6) { e.preventDefault(); e.stopPropagation(); void lookup(buffer); }
        buffer = '';
      } else if (e.key.length === 1) buffer += e.key;
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [paused, lookup]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const code = typed.trim();
    if (!code || searching) return;
    setTyped('');
    void lookup(code);
  };

  return (
    <form onSubmit={submit} style={{ display: 'flex', gap: '8px', padding: '8px', flexShrink: 0, alignItems: 'center' }}>
      <input ref={field} type="text" placeholder="Scan or type a barcode…" aria-label="Barcode" value={typed} onChange={(e) => setTyped(e.target.value)}
        style={{ flex: 1, padding: '8px 12px', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.2)', background: 'rgba(0,0,0,0.3)', color: '#fff' }} />
      {missing && <span role="alert" style={{ color: 'var(--error)', fontSize: '0.85rem' }}>No product for {missing}</span>}
      <button className="btn btn-primary" type="submit" disabled={searching || !typed.trim()}>{searching ? '…' : 'Search'}</button>
    </form>
  );
}
