// The lines of a suggested order while it is being changed on screen.
import type { SuggestedPO } from '../types';

export interface Line { plu_id: string; qty: string }
export const findItem = (sug: SuggestedPO, id: string) => sug.items.find((i) => i.plu_id === id) ?? sug.others.find((i) => i.plu_id === id);
export const lineCost = (sug: SuggestedPO, lines: Line[]) => lines.reduce((t, l) => t + (findItem(sug, l.plu_id)?.cost_price ?? 0) * (Number(l.qty) || 0), 0);
