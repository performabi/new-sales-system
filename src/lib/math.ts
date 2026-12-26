export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Precise decimal arithmetic using integer math to avoid floating-point errors.
 * All operations are performed in integer cents/mills then converted back.
 */
export function moneyMath(op: 'add' | 'sub' | 'mul', a: number, b: number, decimals = 2): number {
  const factor = 10 ** decimals;
  const aInt = Math.round(a * factor);
  const bInt = Math.round(b * factor);
  let result: number;
  if (op === 'add') result = aInt + bInt;
  else if (op === 'sub') result = aInt - bInt;
  else result = Math.round((aInt * bInt) / factor);
  return result / factor;
}

/**
 * Precise sum of multiple numbers using integer math.
 */
export function moneySum(values: number[], decimals = 2): number {
  const factor = 10 ** decimals;
  const sumInt = values.reduce((sum, v) => sum + Math.round(v * factor), 0);
  return sumInt / factor;
}

/**
 * Multiply quantity (can be 3dp for weight) by unit price (2dp) and round to 2dp.
 */
export function qtyPriceTotal(qty: number, unitPrice: number): number {
  // Whole thousandths and pennies, so 0.5 x 20.99 rounds up like the database does
  return Math.round((Math.round(qty * 1000) * Math.round(unitPrice * 100)) / 1000 + 1e-7) / 100;
}

/** Totals exactly as the server works them out: each line rounded to the penny, then added. */
export function basketTotals(tab: { items: Array<{ quantity: number; unit_price: number; line_total?: number }>; discount?: number }) {
  const subtotal = moneySum(tab.items.map((i) => i.line_total ?? qtyPriceTotal(round3(i.quantity), i.unit_price)));
  const discount = Math.min(round2(tab.discount || 0), subtotal);
  return { subtotal, discount, total: round2(subtotal - discount) };
}

/** Today's date on this computer's clock, as YYYY-MM-DD. */
export function localToday(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** What a number box may hold: digits, and one decimal point when decimals are allowed. */
export function cleanNumber(text: string, decimals = 0): string {
  const [whole, ...rest] = text.replace(decimals ? /[^\d.]/g : /\D/g, '').split('.');
  return rest.length ? `${whole.slice(0, 7) || '0'}.${rest.join('').slice(0, decimals)}` : whole.slice(0, 7);
}
