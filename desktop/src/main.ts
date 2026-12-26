import { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, protocol, session, type IpcMainInvokeEvent } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { LocalDevices } from '../../src/devices/desktop';
import type { DeviceConfig, DeviceState } from '../../src/devices/interfaces';
import { Engine, type ApiRequest } from './engine';
import { storageKey } from './key';
import { print } from './printer';
import { ScaleService } from './scale';
import { download } from './update';
import { listPorts, serialAccess } from './serial';
import { Store } from './store';

const HOME = 'app://till';
const DEFAULT_SERVER = process.env.TILL_SERVER || 'https://new-sales-system-rho.vercel.app';
const UI = path.join(__dirname, '..', 'ui');
const SCRIPT = app.isPackaged ? path.join(process.resourcesPath, 'raw-print.ps1') : path.join(__dirname, '..', 'resources', 'raw-print.ps1');
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.json': 'application/json' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
if (process.env.TILL_DATA) app.setPath('userData', process.env.TILL_DATA);

let win: BrowserWindow | null = null;
const send = (channel: string, v: unknown) => { if (win && !win.isDestroyed()) win.webContents.send(channel, v); };

async function serve(engine: Engine, req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (url.host !== 'till') return new Response(null, { status: 404 });
  if (url.pathname.startsWith('/api/')) {
    const text = req.method === 'GET' ? '' : await req.text();
    let body: any;
    try { body = text ? JSON.parse(text) : {}; } catch { return Response.json({ error: 'Invalid request' }, { status: 400 }); }
    const r: ApiRequest = { method: req.method, path: url.pathname.slice(5), query: Object.fromEntries(url.searchParams), headers: Object.fromEntries(req.headers), body };
    const out = await engine.handle(r);
    return Response.json(out.body, { status: out.status });
  }
  let file = path.normalize(path.join(UI, decodeURIComponent(url.pathname)));
  if (!file.startsWith(UI + path.sep) || !path.extname(file)) file = path.join(UI, 'index.html');
  try {
    return new Response(new Uint8Array(await fs.readFile(file)), { headers: { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' } });
  } catch { return new Response('Not found', { status: 404 }); }
}

function open() {
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 900, minHeight: 600, show: false, autoHideMenuBar: true, backgroundColor: '#0b1f26', title: 'Performa Till',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: !app.isPackaged, spellcheck: false },
  });
  win.once('ready-to-show', () => { win!.maximize(); win!.show(); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, to) => { if (!to.startsWith(`${HOME}/`)) e.preventDefault(); });
  win.webContents.on('render-process-gone', () => win?.reload());
  void win.loadURL(`${HOME}/pos/access`);
}

async function start() {
  const dir = app.getPath('userData');
  await fs.mkdir(dir, { recursive: true });
  const store = new Store(path.join(dir, 'till.db'), storageKey(dir));
  const devices: DeviceState = { scale: { link: 'off', weight: null }, printer: { link: 'off' } };
  const push = () => send('devices', devices);

  const scale = new ScaleService(serialAccess, {
    remembered: store.get('scale_port'), remember: (p) => store.set('scale_port', p),
    report: (s) => { devices.scale = s; push(); },
  });
  const local = () => store.get<LocalDevices>('local_devices') ?? {};
  const printers = async () => (win ? (await win.webContents.getPrintersAsync()).map((p) => p.name) : []);

  const apply = async (c: DeviceConfig | null) => {
    if (!c) return;
    // One obvious receipt printer in Windows? Use it without asking.
    if (c.printer.enabled && !local().printer) {
      const likely = (await printers()).filter((n) => /rp-?6\d0|receipt|thermal|\bpos\b|80mm/i.test(n));
      if (likely.length === 1) store.set('local_devices', { ...local(), printer: { type: 'windows', target: likely[0] } });
    }
    const l = local();
    scale.configure(c.scale.enabled ? c.scale.config : null, l.scalePort || '', l.printer?.type === 'serial' ? l.printer.target : '');
    devices.printer = !c.printer.enabled ? { link: 'off' } : l.printer?.target ? { link: 'connected' } : { link: 'off', message: 'Choose how the printer is connected' };
    push();
  };

  const engine = new Engine({ store, version: app.getVersion(), defaultServer: DEFAULT_SERVER, onStatus: (s) => send('status', s), onDevices: (d) => void apply(d) });

  // Nothing in the app needs the camera, location, pop-ups or the wider web
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  protocol.handle('app', (req) => serve(engine, req));

  const on = (name: string, fn: (...a: any[]) => unknown) => ipcMain.handle(name, (e: IpcMainInvokeEvent, ...a) => {
    if (!e.senderFrame?.url.startsWith(`${HOME}/`)) throw new Error('Not allowed');
    return fn(...a);
  });
  on('status', () => engine.status());
  on('sync', async () => { await engine.sync(true); return engine.status(); });
  on('problems', () => engine.problems());
  on('pair', (server: string, code: string) => engine.pair(String(server), String(code)));
  let updating = false;
  on('update', async () => {
    const r = engine.release();
    if (!r) return { ok: false, error: 'This till is up to date' };
    if (updating) return { ok: false, error: 'The update is already downloading' };
    updating = true;
    try {
      const folder = path.join(dir, 'updates');
      await fs.rm(folder, { recursive: true, force: true }); await fs.mkdir(folder, { recursive: true });
      const file = await download(r, folder);
      if (process.platform !== 'win32') return { ok: false, error: 'Updates can only be installed on Windows' };
      // The installer closes this app, replaces it and starts it again. Saved sales are not touched.
      spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
      setTimeout(() => app.quit(), 500);
      return { ok: true };
    } catch (e) { return { ok: false, error: (e as Error).message }; } finally { updating = false; }
  });
  on('devices:state', () => devices);
  on('devices:list', async () => ({ ports: await listPorts().catch(() => []), printers: await printers() }));
  on('devices:local', () => local());
  on('devices:set', async (v: LocalDevices) => {
    const p = v?.printer;
    store.set('local_devices', { scalePort: String(v?.scalePort || ''), printer: p && ['windows', 'serial', 'network'].includes(p.type) ? { type: p.type, target: String(p.target || '') } : undefined });
    await apply(engine.deviceConfig());
  });
  on('devices:find', async () => ({ port: await scale.find() }));
  on('devices:print', async (bytes: Uint8Array) => {
    const c = engine.deviceConfig(); const target = local().printer;
    if (!c?.printer.enabled || !target?.target) return { ok: false, error: 'No receipt printer is set up. Open Devices to choose one.' };
    if (!(bytes instanceof Uint8Array) || bytes.length > 200_000) return { ok: false, error: 'Nothing to print' };
    try { await print(target, c.printer.config, bytes, SCRIPT); devices.printer = { link: 'connected' }; push(); return { ok: true }; } catch (e) {
      const error = (e as Error).message; devices.printer = { link: 'error', message: error }; push(); return { ok: false, error };
    }
  });

  open();
  win!.webContents.once('did-finish-load', () => { void apply(engine.deviceConfig()); engine.start(); });
  powerSaveBlocker.start('prevent-display-sleep');
  app.on('will-quit', () => { engine.stop(); scale.stop(); store.close(); });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(start).catch((e: Error) => { dialog.showErrorBox('Performa Till could not start', e.message); app.exit(1); });
}
