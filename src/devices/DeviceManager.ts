// One place for the scale, printer and drawer, whether this is the installed till or a browser.
// There is no simulated hardware here: with no scale, the till asks for the weight.
import { BrowserPrinter, BrowserScale, choosePort, serialSupported } from './BrowserSerial';
import { desktop } from './desktop';
import { buildReceipt, drawerKickBytes } from './escpos';
import type { DeviceConfig, DeviceState, ReceiptLine } from './interfaces';

const OFF: DeviceState = { scale: { link: 'off', weight: null }, printer: { link: 'off' } };

class DeviceManager {
  private state: DeviceState = OFF;
  private listeners = new Set<() => void>();
  private config: DeviceConfig | null = null;
  private applied = '';
  private scale: BrowserScale | null = null;
  private printer: BrowserPrinter | null = null;

  constructor() {
    if (desktop) {
      desktop.devices.onState((s) => this.set(s));
      void desktop.devices.state().then((s) => this.set(s));
    }
  }

  getState = () => this.state;
  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  getConfig = () => this.config;

  private set(patch: Partial<DeviceState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  applyConfig(config: DeviceConfig) {
    this.config = config;
    const sig = JSON.stringify([config.scale, config.printer]);
    if (desktop || sig === this.applied) return; // the installed till reads the same settings itself
    this.applied = sig;
    void this.scale?.stop();
    this.scale = null; this.printer = null;
    this.set({ ...OFF });
    if (!serialSupported) {
      if (config.scale?.enabled) this.set({ scale: { link: 'error', weight: null, message: 'Use Chrome or Edge, or the installed till, to connect a scale' } });
      return;
    }
    if (config.scale?.enabled) void this.connectScale(false);
    if (config.printer?.enabled) void this.connectPrinter(false);
  }

  /** choose = true opens the browser's port list and must come from a click. */
  async connectScale(choose: boolean) {
    if (!this.config || desktop) return;
    try {
      const port = choose ? await choosePort('scale') : undefined;
      await this.scale?.stop();
      const scale = new BrowserScale(this.config.scale.config, (link, weight, message) => { if (this.scale === scale) this.set({ scale: { link, weight, message } }); });
      this.scale = scale;
      void scale.start(port);
    } catch (e) {
      if ((e as Error).name !== 'NotFoundError') this.set({ scale: { link: 'error', weight: null, message: (e as Error).message } });
    }
  }

  async connectPrinter(choose: boolean) {
    if (!this.config || desktop) return;
    try {
      const port = choose ? await choosePort('printer') : undefined;
      const p = new BrowserPrinter(this.config.printer.config);
      const ok = await p.start(port);
      this.printer = ok ? p : null;
      this.set({ printer: ok ? { link: 'connected' } : { link: 'off', message: 'Click Connect to choose the printer' } });
    } catch (e) {
      if ((e as Error).name !== 'NotFoundError') this.set({ printer: { link: 'error', message: (e as Error).message } });
    }
  }

  private async send(bytes: Uint8Array): Promise<string | null> {
    if (desktop) { const r = await desktop.devices.print(bytes); return r.ok ? null : r.error || 'The printer did not respond'; }
    if (!this.printer) return 'No receipt printer connected';
    try { await this.printer.write(bytes); return null; } catch (e) {
      this.set({ printer: { link: 'error', message: (e as Error).message } });
      return (e as Error).message;
    }
  }

  get canPrint() { return !!this.config?.printer?.enabled && (!!desktop || this.state.printer.link === 'connected'); }

  /** Returns null when printed, otherwise the reason. */
  /** Characters across the paper: 48 on 80 mm, 32 on 58 mm */
  get columns() { return this.config?.printer?.config?.columns ?? 48; }
  print(lines: ReceiptLine[]) { return this.send(buildReceipt(lines, this.columns)); }

  async openDrawer(): Promise<string | null> {
    if (!this.config?.drawer?.enabled) return null;
    return this.send(drawerKickBytes(this.config.drawer.config?.pin ?? 0));
  }
}

export const deviceManager = new DeviceManager();
