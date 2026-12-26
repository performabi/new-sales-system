import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { DEFAULT_LABELS, type LabelDesign, type ProductLabel } from '../../lib/labelDesign';

export interface Labels { design: LabelDesign; products: Record<string, ProductLabel>; store: { name?: string; address?: string; postcode?: string } | null }

export function useLabels(storeId: string) {
  const [labels, setLabels] = useState<Labels>({ design: DEFAULT_LABELS, products: {}, store: null });
  const [loaded, setLoaded] = useState(false);
  const load = useCallback(async () => {
    try {
      const r = await apiFetch(`/api/settings/labels?store_id=${encodeURIComponent(storeId)}`);
      if (!r.ok) return;
      const j = await r.json();
      setLabels({ design: { ...DEFAULT_LABELS, ...(j.design || {}) }, products: j.products || {}, store: j.store || null });
      setLoaded(true);
    } catch { /* offline with nothing saved yet: the defaults stand */ }
  }, [storeId]);
  useEffect(() => { void load(); }, [load]);
  return { labels, setLabels, loaded, reload: load };
}
