// Keeps the scale connected: finds it, reads it, and reconnects by itself.
import { ScaleParser, pollBytes } from '../../src/devices/scaleProtocol';
import type { DeviceState, ScaleProfile } from '../../src/devices/interfaces';

export interface Port {
  write(data: Uint8Array): void;
  close(): void;
  onData(cb: (b: Uint8Array) => void): void;
  onClose(cb: () => void): void;
}
export interface SerialAccess { list(): Promise<string[]>; open(path: string, profile: ScaleProfile): Promise<Port> }
type ScaleState = DeviceState['scale'];
/** The system needs a moment to let go of a port before it can be opened again. */
const RELEASE_MS = 500;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ScaleService {
  private serial: SerialAccess;
  private report: (s: ScaleState) => void;
  private profile: ScaleProfile | null = null;
  private chosen = '';
  private avoid = '';
  private remembered: string | null;
  private remember: (path: string) => void;
  private generation = 0;
  private port: Port | null = null;
  private last = '';

  constructor(serial: SerialAccess, opts: { report: (s: ScaleState) => void; remembered: string | null; remember: (path: string) => void }) {
    this.serial = serial; this.report = opts.report; this.remembered = opts.remembered; this.remember = opts.remember;
  }

  private say(s: ScaleState) {
    const sig = JSON.stringify(s);
    if (sig !== this.last) { this.last = sig; this.report(s); }
  }

  /** profile = null switches the scale off. avoid = the printer's port, never probed. */
  configure(profile: ScaleProfile | null, chosen: string, avoid: string) {
    if (JSON.stringify([profile, chosen, avoid]) === JSON.stringify([this.profile, this.chosen, this.avoid]) && this.generation) return;
    this.profile = profile; this.chosen = chosen; this.avoid = avoid;
    void this.run();
  }

  stop() { this.generation++; this.port?.close(); this.port = null; }

  private async run() {
    this.stop();
    const g = this.generation; const live = () => g === this.generation;
    if (!this.profile) return this.say({ link: 'off', weight: null });
    this.say({ link: 'connecting', weight: null });
    await wait(RELEASE_MS);
    let tried = '';
    while (live()) {
      const ports = (await this.serial.list().catch(() => [] as string[])).filter((p) => p !== this.avoid);
      let path = this.chosen;
      if (!path && this.remembered && ports.includes(this.remembered)) path = this.remembered;
      // Look on every port when something was plugged in or out, not over and over
      if (!path && ports.join() !== tried) { tried = ports.join(); path = (await this.search(ports, live)) ?? ''; }
      if (!live()) return;
      if (path && ports.includes(path)) await this.read(path, live);
      else this.say({ link: 'error', weight: null, message: this.chosen ? `Nothing is plugged into ${this.chosen}` : 'No scale found. Check it is switched on and plugged in.' });
      if (live()) await wait(2000);
    }
  }

  private async read(path: string, live: () => boolean) {
    const profile = this.profile!;
    let port: Port;
    try { port = await this.serial.open(path, profile); } catch (e) {
      return this.say({ link: 'error', weight: null, message: `Could not open ${path}: ${(e as Error).message}` });
    }
    if (!live()) return port.close();
    this.port = port;
    const parser = new ScaleParser(profile); const ask = pollBytes(profile);
    let heard = Date.now(); let gone = false; let ever = false;
    port.onClose(() => { gone = true; });
    port.onData((b) => {
      if (!live()) return;
      for (const e of parser.push(b)) {
        heard = Date.now();
        if (!ever) { ever = true; this.remembered = path; this.remember(path); }
        this.say('weight' in e ? { link: 'connected', weight: e.weight } : { link: 'connected', weight: null, message: e.error });
      }
    });
    while (live() && !gone) {
      const quiet = Date.now() - heard;
      if (ask && (profile.poll !== 'auto' || quiet > 700)) port.write(ask);
      // A weight that is no longer being confirmed must not stay on screen
      if (quiet > 2500) this.say({ link: 'connected', weight: null, message: 'No weight received from the scale' });
      if (quiet > 15_000 && !this.chosen) { this.remembered = null; break; } // wrong port: look again
      await wait(300);
    }
    port.close();
    if (this.port === port) this.port = null;
    if (live()) this.say({ link: 'error', weight: null, message: 'Scale disconnected. Reconnecting…' });
  }

  private async search(ports: string[], live: () => boolean): Promise<string | null> {
    const profile = this.profile; if (!profile) return null;
    for (const path of ports) {
      if (!live()) return null;
      let port: Port;
      try { port = await this.serial.open(path, profile); } catch { continue; } // in use by something else
      const parser = new ScaleParser(profile); const ask = pollBytes(profile); let found = false;
      port.onData((b) => { if (parser.push(b).length) found = true; });
      for (let i = 0; i < 10 && !found; i++) { if (ask) port.write(ask); await wait(250); }
      port.close(); await wait(RELEASE_MS);
      if (found) return path;
    }
    return null;
  }

  /** The "Find My Scale" button. */
  async find(): Promise<string | null> {
    if (!this.profile) return null;
    this.stop();
    const g = this.generation;
    this.say({ link: 'connecting', weight: null });
    await wait(RELEASE_MS);
    const ports = (await this.serial.list().catch(() => [] as string[])).filter((p) => p !== this.avoid);
    const path = await this.search(ports, () => g === this.generation);
    if (path) { this.remembered = path; this.remember(path); }
    void this.run();
    return path;
  }
}
