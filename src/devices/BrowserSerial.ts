// Scale and printer over Web Serial, for tills running in Chrome or Edge.
// Once allowed, a port is remembered and reopened after a refresh or a restart.
import { ScaleParser, pollBytes } from './scaleProtocol';
import type { LinkState, PrinterProfile, ScaleProfile, Weight } from './interfaces';

export const serialSupported = typeof navigator !== 'undefined' && 'serial' in navigator;
type Role = 'scale' | 'printer';
const key = (role: Role) => `pos_port_${role}`;
const idOf = (p: SerialPort) => { const i = p.getInfo(); return `${i.usbVendorId ?? 'com'}:${i.usbProductId ?? ''}`; };

async function rememberedPort(role: Role): Promise<SerialPort | null> {
  const saved = localStorage.getItem(key(role));
  if (!saved || !serialSupported) return null;
  return (await navigator.serial.getPorts()).find((p) => idOf(p) === saved) ?? null;
}

/** Must run from a click: the browser shows its port list. */
export async function choosePort(role: Role): Promise<SerialPort> {
  const port = await navigator.serial.requestPort();
  localStorage.setItem(key(role), idOf(port));
  return port;
}

const settings = (p: ScaleProfile | PrinterProfile): SerialOptions => ({
  baudRate: p.baud || 9600,
  dataBits: 'dataBits' in p ? p.dataBits ?? 8 : 8,
  stopBits: 'stopBits' in p ? p.stopBits ?? 1 : 1,
  parity: 'parity' in p ? p.parity ?? 'none' : 'none',
});

export class BrowserScale {
  private port: SerialPort | null = null;
  private stopped = false;
  private lastData = 0;
  private profile: ScaleProfile;
  private report: (link: LinkState, weight: Weight | null, message?: string) => void;

  constructor(profile: ScaleProfile, report: (link: LinkState, weight: Weight | null, message?: string) => void) {
    this.profile = profile; this.report = report;
  }

  async start(chosen?: SerialPort) {
    const port = chosen ?? (await rememberedPort('scale'));
    if (!port) return this.report('off', null, 'Click Connect to choose the scale');
    this.port = port;
    this.report('connecting', null);
    try {
      if (!port.readable) await port.open(settings(this.profile));
    } catch (e) {
      return this.report('error', null, `Could not open the scale: ${(e as Error).message}`);
    }
    void this.poll();
    const parser = new ScaleParser(this.profile);
    while (!this.stopped && port.readable) {
      const reader = port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done || this.stopped) break;
          for (const e of parser.push(value)) {
            this.lastData = Date.now();
            if ('weight' in e) this.report('connected', e.weight); else this.report('connected', null, e.error);
          }
        }
      } catch { break; } finally { reader.releaseLock(); }
    }
    if (!this.stopped) this.report('error', null, 'The scale was unplugged');
  }

  private async poll() {
    const ask = pollBytes(this.profile);
    while (!this.stopped && this.port?.writable) {
      await new Promise((r) => setTimeout(r, 400));
      const quiet = Date.now() - this.lastData;
      if (quiet > 2500) this.report('connected', null, 'No weight received from the scale');
      if (!ask || (this.profile.poll === 'auto' && quiet < 1000)) continue;
      const w = this.port?.writable?.getWriter();
      try { await w?.write(ask); } catch { /* the read loop reports it */ } finally { w?.releaseLock(); }
    }
  }

  async stop() {
    this.stopped = true;
    // Chrome will not close a port that is being read, so let the page unload do it
    this.port = null;
  }
}

export class BrowserPrinter {
  private profile: PrinterProfile;
  private port: SerialPort | null = null;
  constructor(profile: PrinterProfile) { this.profile = profile; }

  async start(chosen?: SerialPort): Promise<boolean> {
    this.port = chosen ?? (await rememberedPort('printer'));
    if (!this.port) return false;
    if (!this.port.writable) await this.port.open(settings(this.profile));
    return true;
  }

  async write(bytes: Uint8Array) {
    const w = this.port?.writable?.getWriter();
    if (!w) throw new Error('Printer not connected');
    try { await w.write(new Uint8Array(bytes)); } finally { w.releaseLock(); }
  }
}
