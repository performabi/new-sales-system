// Shelf tickets and counter pack labels: what a company can set, and the rules behind them.
// Used by the server as well, so nothing here may touch the screen.
import { ALLERGENS } from './allergens.js';
import { eanCheckDigit, labelFormatProblem, type LabelFormat } from './scaleLabel.js';

export interface LabelDesign {
  logo: string;            // small PNG or JPG as a data address, or ''
  accent: string;          // colour of the ticket header
  tagline: string;         // short line under the logo, e.g. "Family butcher since 1985"
  note: string;            // small print at the foot of a ticket
  show_number: boolean;
  show_allergens: boolean;
  show_barcode: boolean;
  /** Pack labels: a label printer through the print window, or the till's receipt printer */
  pack_printer: 'label' | 'receipt';
  pack_width: number;      // mm
  pack_height: number;     // mm
}
export const DEFAULT_LABELS: LabelDesign = { logo: '', accent: '#7f1d1d', tagline: '', note: '', show_number: true, show_allergens: true, show_barcode: true, pack_printer: 'label', pack_width: 58, pack_height: 80 };

/** What goes on one product's pack label. */
export interface ProductLabel { ingredients: string; use_by_days: number | null; storage: string; origin: string }
export const NO_LABEL: ProductLabel = { ingredients: '', use_by_days: null, storage: 'Keep refrigerated below 5°C', origin: '' };

const line = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const within = (v: unknown, min: number, max: number, or: number) => (Number(v) >= min && Number(v) <= max ? Math.round(Number(v)) : or);

export function cleanLabels(v: any): LabelDesign | { error: string } {
  const logo = String(v?.logo ?? '');
  if (logo && (logo.length > 150_000 || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(logo))) return { error: 'That logo cannot be used. Choose it again.' };
  return {
    logo, accent: /^#[0-9a-f]{6}$/i.test(v?.accent) ? v.accent : DEFAULT_LABELS.accent,
    tagline: line(v?.tagline, 60), note: line(v?.note, 90),
    show_number: v?.show_number !== false, show_allergens: v?.show_allergens !== false, show_barcode: v?.show_barcode !== false,
    pack_printer: v?.pack_printer === 'receipt' ? 'receipt' : 'label',
    pack_width: within(v?.pack_width, 40, 110, DEFAULT_LABELS.pack_width), pack_height: within(v?.pack_height, 30, 160, DEFAULT_LABELS.pack_height),
  };
}

export function cleanProductLabel(v: any): ProductLabel {
  const days = Number(v?.use_by_days);
  return { ingredients: line(v?.ingredients, 1000), use_by_days: v?.use_by_days !== '' && v?.use_by_days != null && Number.isInteger(days) && days >= 0 && days <= 365 ? days : null, storage: line(v?.storage, 80), origin: line(v?.origin, 80) };
}

// Words in an ingredients list that name each of the 14 allergens
const WORDS: Record<(typeof ALLERGENS)[number], string> = {
  celery: 'celery|celeriac', gluten: 'gluten|wheat|barley|rye|oats?|spelt|semolina', crustaceans: 'crustaceans?|prawns?|shrimps?|crab|lobster|crayfish|scampi',
  egg: 'eggs?', fish: 'fish|anchovy|anchovies|cod|salmon|tuna|haddock', lupin: 'lupin', milk: 'milk|(?<!peanut |cocoa |shea )butter|cream|cheese|whey|casein|lactose|yoghurt|yogurt',
  molluscs: 'molluscs?|mussels?|oysters?|squid|octopus|clams?|scallops?|snails?', mustard: 'mustard', nuts: 'nuts?|almonds?|hazelnuts?|walnuts?|cashews?|pecans?|pistachios?|macadamias?',
  peanuts: 'peanuts?|groundnuts?', sesame: 'sesame|tahini', soya: 'soya|soy|soybeans?', sulphites: 'sulphites?|sulphur dioxide|metabisulphite|bisulphite',
};
const finder = (names: readonly string[]) => new RegExp(`\\b(${names.map((n) => WORDS[n as keyof typeof WORDS]).join('|')})\\b`, 'gi');

/** The list cut into plain and allergen pieces, so allergens can be printed to stand out. */
export function emphasise(ingredients: string): Array<{ text: string; allergen: boolean }> {
  return ingredients.split(finder(ALLERGENS)).map((text, i) => ({ text, allergen: i % 2 === 1 })).filter((p) => p.text);
}

/** Allergens ticked on the product that its ingredients list never names. A label must not print like that. */
export const missingAllergens = (ticked: string[] | undefined, ingredients: string): string[] =>
  (ticked || []).filter((a) => a in WORDS && !finder([a]).test(ingredients));

/** The barcode a till reads back as this product at this price or weight. null = it does not fit the pattern. */
export function scaleBarcode(f: LabelFormat | null | undefined, pluNumber: string, total: number, kg: number): string | null {
  if (!f || labelFormatProblem(f.pattern)) return null;
  const slots = (c: string) => f.pattern.split('').filter((x) => x === c).length;
  const item = pluNumber.replace(/^0+(?=\d)/, ''); const value = String(Math.round(f.value === 'price' ? total * 100 : kg * 1000));
  if (!/^\d+$/.test(item) || item.length > slots('I') || value.length > slots('V')) return null;
  const digits = { I: [...item.padStart(slots('I'), '0')], V: [...value.padStart(slots('V'), '0')] };
  const code = [...f.pattern.slice(0, 12)].map((p) => (p === 'I' ? digits.I.shift() : p === 'V' ? digits.V.shift() : p === 'X' ? '0' : p)).join('');
  return code + eanCheckDigit(code);
}

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
const flip = (s: string) => [...s].map((c) => (c === '1' ? '0' : '1')).join('');

/** The 95 bars of a 13-digit barcode (1 = black), or null if the number is not a valid one. */
export function ean13Bars(code: string): string | null {
  if (!/^\d{13}$/.test(code) || eanCheckDigit(code.slice(0, 12)) !== Number(code[12])) return null;
  const left = [...code.slice(1, 7)].map((d, i) => (PARITY[Number(code[0])][i] === 'L' ? L[Number(d)] : [...flip(L[Number(d)])].reverse().join('')));
  const right = [...code.slice(7)].map((d) => flip(L[Number(d)]));
  return `101${left.join('')}01010${right.join('')}101`;
}
