// What a store may add to the top and bottom of its receipts.

export const IMAGE_MAX_W = 384; // dots: fits both 58 mm and 80 mm printers
export const IMAGE_MAX_H = 160;
export const TEXT_MAX = 300;
export const LINES_MAX = 6;

/** A black and white picture: `data` for the screen, `bits` (one per dot) for the printer. */
export interface ReceiptImage { w: number; h: number; bits: string; data: string }
export interface ReceiptDesign {
  header_text: string; footer_text: string; header_image: ReceiptImage | null; footer_image: ReceiptImage | null;
  show_server: boolean; show_items: boolean; auto_print: boolean;
}

export const EMPTY_DESIGN: ReceiptDesign = { header_text: '', footer_text: '', header_image: null, footer_image: null, show_server: true, show_items: true, auto_print: false };

const text = (v: unknown) => String(v ?? '').replace(/\r/g, '').replace(/[^\S\n]+/g, ' ').trim().split('\n').slice(0, LINES_MAX).join('\n').slice(0, TEXT_MAX);

function image(v: any): ReceiptImage | null | undefined {
  if (v == null) return null;
  const { w, h, bits, data } = v;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 8 || w > IMAGE_MAX_W || w % 8 || h < 1 || h > IMAGE_MAX_H) return undefined;
  if (typeof bits !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(bits) || bits.length !== Math.ceil((w / 8) * h / 3) * 4) return undefined;
  if (typeof data !== 'string' || data.length > 60_000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(data)) return undefined;
  return { w, h, bits, data };
}

/** The design tidied up, or the reason it cannot be saved. */
export function cleanDesign(v: any): ReceiptDesign | { error: string } {
  const header_image = image(v?.header_image); const footer_image = image(v?.footer_image);
  if (header_image === undefined || footer_image === undefined) return { error: 'That picture cannot be used. Choose it again.' };
  return { header_text: text(v?.header_text), footer_text: text(v?.footer_text), header_image, footer_image, show_server: v?.show_server !== false, show_items: v?.show_items !== false, auto_print: v?.auto_print === true };
}

/** Turns the colours of a picture into printer dots, and back into black and white for the screen. */
export function toDots(rgba: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const bits = new Uint8Array((w / 8) * h);
  for (let i = 0; i < w * h; i++) {
    const a = rgba[i * 4 + 3] / 255; // see-through counts as white paper
    const light = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) * a + 255 * (1 - a);
    const black = light < 160;
    if (black) bits[i >> 3] |= 0x80 >> (i & 7);
    rgba.fill(black ? 0 : 255, i * 4, i * 4 + 3); rgba[i * 4 + 3] = 255;
  }
  return bits;
}
