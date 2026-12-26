// Barcodes printed by a counter scale: a normal 13-digit barcode whose digits
// hold the product number and either the price or the weight.
export interface LabelFormat {
  enabled: boolean;
  /** 13 characters. Digits must match exactly, I = product number, V = value, X = ignore, C = check digit */
  pattern: string;
  /** price in pence, or weight in grams */
  value: 'price' | 'weight';
}
export const DEFAULT_LABEL: LabelFormat = { enabled: false, pattern: '2XIIIIIVVVVVC', value: 'price' };

export function labelFormatProblem(p: string): string | null {
  if (!/^[0-9IVXC]{13}$/.test(p)) return 'The pattern needs exactly 13 characters: digits, I, V, X and C';
  if (p[0] !== '2') return 'Scale labels start with 2, so the pattern must too';
  if (!/^[^I]*I{3,6}[^I]*$/.test(p)) return 'Put 3 to 6 I characters together for the product number';
  if (!/^[^V]*V{4,6}[^V]*$/.test(p)) return 'Put 4 to 6 V characters together for the price or weight';
  if (p.slice(0, 12).includes('C') || p[12] !== 'C') return 'The last character must be C, the check digit';
  return null;
}

export function eanCheckDigit(first12: string): number {
  const sum = [...first12].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10;
}

/** null = not a scale label. The product number has its leading zeros removed. */
export function readLabel(code: string, f: LabelFormat | null | undefined): { item: string; value: number } | null {
  if (!f?.enabled || !/^\d{13}$/.test(code) || labelFormatProblem(f.pattern)) return null;
  if (eanCheckDigit(code.slice(0, 12)) !== Number(code[12])) return null;
  let item = ''; let value = '';
  for (let i = 0; i < 12; i++) {
    const p = f.pattern[i];
    if (p === 'I') item += code[i]; else if (p === 'V') value += code[i];
    else if (p !== 'X' && p !== code[i]) return null;
  }
  return { item: item.replace(/^0+(?=\d)/, ''), value: Number(value) };
}

export const sameProductNumber = (a: string, b: string) => a.replace(/^0+(?=.)/, '') === b.replace(/^0+(?=.)/, '');

/** Turns a label into a basket line at the shop's price per kilo. */
export function labelLine(l: { value: number }, f: LabelFormat, pricePerKg: number, byWeight: boolean): { quantity: number; line_total?: number } | { error: string } {
  if (!l.value) return { error: 'This label has no price or weight on it' };
  if (f.value === 'weight') return byWeight ? { quantity: l.value / 1000 } : { error: 'This product is not sold by weight' };
  const price = l.value / 100;
  if (!byWeight) return Math.abs(price - pricePerKg) < 0.005 ? { quantity: 1 } : { error: `The label says £${price.toFixed(2)} but the till price is £${pricePerKg.toFixed(2)}` };
  if (!(pricePerKg > 0)) return { error: 'This product has no price' };
  const quantity = Math.round((price / pricePerKg) * 1000) / 1000;
  return quantity > 0 ? { quantity, line_total: price } : { error: 'The label price is too small' };
}
