// Sends raw ESC/POS bytes to the receipt printer by network, serial cable or Windows printer.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { LocalDevices } from '../../src/devices/desktop';
import type { PrinterProfile } from '../../src/devices/interfaces';
import { openPort } from './serial';

type Target = NonNullable<LocalDevices['printer']>;

function toNetwork(target: string, data: Uint8Array): Promise<void> {
  const m = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(target);
  if (!m) return Promise.reject(new Error('The printer address is not valid'));
  return new Promise((resolve, reject) => {
    const s = net.connect({ host: m[1], port: Number(m[2] || 9100) });
    s.setTimeout(5000, () => s.destroy(new Error('The printer did not answer. Is it on, and is the address right?')));
    s.on('error', reject);
    s.on('connect', () => s.end(Buffer.from(data)));
    s.on('finish', () => resolve());
  });
}

async function toSerial(target: string, profile: PrinterProfile, data: Uint8Array): Promise<void> {
  const port = await openPort(target, profile);
  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('The printer did not take the receipt')), 8000);
      port.on('error', reject);
      port.write(Buffer.from(data), () => port.drain((e) => { clearTimeout(t); if (e) reject(e); else resolve(); }));
    });
  } finally { port.close(() => {}); }
}

/** Hands the bytes to the Windows spooler untouched, so it works with the printer's own driver. */
async function toWindows(target: string, data: Uint8Array, script: string): Promise<void> {
  const file = path.join(os.tmpdir(), `till-${crypto.randomUUID()}.bin`);
  await fs.writeFile(file, data, { mode: 0o600 });
  try {
    await new Promise<void>((resolve, reject) => {
      const [cmd, args] = process.platform === 'win32'
        ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script]]
        : ['lp', ['-d', target, '-o', 'raw', file]];
      execFile(cmd, args as string[], { timeout: 20_000, windowsHide: true, env: { ...process.env, TILL_PRINTER: target, TILL_FILE: file } },
        (e, _out, err) => (e ? reject(new Error(err.trim().split('\n')[0] || 'Windows could not print')) : resolve()));
    });
  } finally { await fs.rm(file, { force: true }); }
}

let queue: Promise<unknown> = Promise.resolve();
/** One job at a time, so a receipt and the drawer signal never mix. */
export function print(target: Target, profile: PrinterProfile, data: Uint8Array, script: string): Promise<void> {
  const job = queue.then(() => (target.type === 'network' ? toNetwork(target.target, data) : target.type === 'serial' ? toSerial(target.target, profile, data) : toWindows(target.target, data, script)));
  queue = job.catch(() => {});
  return job;
}
