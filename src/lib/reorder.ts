// How much of a product to order. Used by head office suggestions.
import { round2, round3 } from './math.js';

export const SALES_DAYS = 28;      // how far back sales are read
export const DELIVERY_DAYS = 56;   // how far back deliveries are read
export const DEFAULT_EVERY = 7;    // a product delivered fewer than twice is taken as weekly

export interface ReorderInput {
  sold: number; soldDays: number; inStock: number; onOrder: number; leadDays: number;
  /** Days goods arrived, as YYYY-MM-DD, any order, repeats allowed */
  deliveryDates: string[];
}
export interface ReorderResult { avgDaily: number; everyDays: number; deliveries: number; daysLeft: number | null; suggested: number }

/** Average days between deliveries. */
export function deliveryEvery(dates: string[]): { everyDays: number; deliveries: number } {
  const days = [...new Set(dates)].sort();
  if (days.length < 2) return { everyDays: DEFAULT_EVERY, deliveries: days.length };
  const span = (Date.parse(days[days.length - 1]) - Date.parse(days[0])) / 86_400_000;
  return { everyDays: Math.min(28, Math.max(1, Math.round(span / (days.length - 1)))), deliveries: days.length };
}

/**
 * Order enough to last until the delivery after this one: sales per day x (days between
 * deliveries + lead time), less what is on the shelf and already coming.
 */
export function reorder(i: ReorderInput): ReorderResult {
  const avg = i.soldDays > 0 ? Math.max(0, i.sold) / i.soldDays : 0;
  const { everyDays, deliveries } = deliveryEvery(i.deliveryDates);
  const have = Math.max(0, i.inStock) + Math.max(0, i.onOrder);
  const short = round3(avg * (everyDays + Math.max(0, i.leadDays)) - have);
  return {
    avgDaily: round2(avg), everyDays, deliveries,
    daysLeft: avg > 0 ? Math.floor(round3(have / avg)) : null,
    suggested: avg > 0 && short > 0 ? Math.ceil(short) : 0,
  };
}
