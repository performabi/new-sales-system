/* eslint-disable no-control-regex -- scales speak in control characters */
// Turns bytes from a scale into weights. Shared by the browser till and the installed till.
import type { ScaleProfile, Weight } from './interfaces';

export type ScaleEvent = { weight: Weight } | { error: string };

const LB = 0.45359237;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

function toKg(n: number, unit: string | undefined): number {
  return round3(unit === 'g' ? n / 1000 : unit === 'lb' ? n * LB : n);
}

/**
 * DIGI DS-781/782 standard text (service manual, section 4):
 *   status byte, condition byte, CR, '0'+net, CR, ['4'+tare, CR, 'U'+unit price, CR, 'T'+total, CR,] LF
 * Condition: bit 4 under, bit 3 over, bit 2 negative, bit 1 stable. Status bits 4-3: price base (1x = pounds).
 */
function parseDigi(frame: string): ScaleEvent | null {
  const parts = frame.split('\r');
  const head = parts[0].replace(/[\x05\x06\x15]/g, '');
  const net = parts[1];
  if (head.length < 2 || !net || net[0] !== '0') return null;
  const status = head.charCodeAt(head.length - 2);
  const cond = head.charCodeAt(head.length - 1);
  if (!(status & 0x40) || !(cond & 0x40)) return null;
  if (cond & 0x08) return { error: 'Too much weight on the scale' };
  if (cond & 0x10) return { error: 'Scale is below zero. Press its zero key.' };
  if (status & 0x10) return { error: 'The scale is set to pounds. Set it to kilograms.' };
  const text = net.slice(1).trim();
  if (!/^-?\d*\.?\d+$/.test(text)) return null;
  const n = Math.abs(parseFloat(text));
  return { weight: { kg: round3(cond & 0x04 ? -n : n), stable: !!(cond & 0x02) } };
}

export class ScaleParser {
  private buffer = '';
  private last: number | null = null;
  private same = 0;
  private profile: ScaleProfile;

  constructor(profile: ScaleProfile) { this.profile = profile; }

  push(bytes: Uint8Array): ScaleEvent[] {
    for (const b of bytes) this.buffer += String.fromCharCode(this.profile.dataBits === 7 ? b & 0x7f : b);
    const digi = this.profile.protocol === 'digi';
    const frames = this.buffer.split(digi ? '\n' : /[\r\n\x03]+/);
    this.buffer = (frames.pop() ?? '').slice(-512);
    const out: ScaleEvent[] = [];
    for (const f of frames) {
      const e = digi ? parseDigi(f) : this.parseText(f);
      if (e) out.push(e);
    }
    return out;
  }

  private parseText(line: string): ScaleEvent | null {
    let n: number; let unit: string | undefined;
    if (this.profile.protocol === 'ascii') {
      const m = /([-+]?)\s*(\d*\.?\d+)\s*(kg|lb|g)\b/i.exec(line);
      if (!m) return null;
      n = parseFloat(m[2]) * (m[1] === '-' ? -1 : 1); unit = m[3].toLowerCase();
    } else {
      const m = this.profile.protocol === 'bare' ? /^\s*([-+]?\d*\.?\d+)\s*$/.exec(line) : new RegExp(this.profile.regex || '(?!)').exec(line);
      if (!m?.[1]) return null;
      n = parseFloat(m[1].replace(/\s/g, '')); unit = this.profile.unit;
    }
    if (!Number.isFinite(n)) return null;
    const kg = toKg(n, unit);
    if (Math.abs(kg) > 1000) return null;
    // Use the scale's own stable flag when it sends one, otherwise wait for 3 equal readings
    this.same = kg === this.last ? this.same + 1 : 0;
    this.last = kg;
    const stable = /\bUS\b/.test(line) ? false : /\bST\b/.test(line) ? true : this.same >= 2;
    return { weight: { kg, stable } };
  }
}

/** Bytes that ask a scale for its weight, or null when it streams by itself. */
export function pollBytes(profile: ScaleProfile): Uint8Array | null {
  const p = (profile.poll || 'none').trim();
  if (p === 'none') return null;
  if (p === 'auto' || p === 'enq') return new Uint8Array([0x05]);
  const hex = p.replace(/[^0-9a-f]/gi, '');
  return hex.length >= 2 && hex.length % 2 === 0 ? Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16)) : null;
}
