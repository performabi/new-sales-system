import { SerialPort } from 'serialport';
import type { PrinterProfile, ScaleProfile } from '../../src/devices/interfaces';
import type { Port, SerialAccess } from './scale';

export async function listPorts(): Promise<Array<{ path: string; label: string }>> {
  const ports = await SerialPort.list().catch((e) => { console.error('Could not list ports:', e.message); return []; });
  const extra = process.env.TILL_TEST_PORT ? [{ path: process.env.TILL_TEST_PORT, label: 'Test port' }] : [];
  return ports
    .filter((p) => process.platform === 'win32' || p.vendorId || /ttyUSB|ttyACM/.test(p.path))
    .map((p) => ({ path: p.path, label: `${p.path}${(p as any).friendlyName || p.manufacturer ? ` (${((p as any).friendlyName || p.manufacturer).replace(/\s*\(COM\d+\)/, '')})` : ''}` }))
    .concat(extra);
}

export function openPort(path: string, s: ScaleProfile | PrinterProfile): Promise<SerialPort> {
  const o = s as ScaleProfile;
  return new Promise((resolve, reject) => {
    const port = new SerialPort({ path, baudRate: o.baud || 9600, dataBits: o.dataBits ?? 8, stopBits: o.stopBits ?? 1, parity: o.parity ?? 'none', autoOpen: false });
    port.open((e) => (e ? reject(e) : resolve(port)));
  });
}

export const serialAccess: SerialAccess = {
  list: async () => (await listPorts()).map((p) => p.path),
  open: async (path, profile): Promise<Port> => {
    const port = await openPort(path, profile);
    port.on('error', () => port.destroy());
    // Many scales power their cable electronics from these lines
    port.set({ dtr: true, rts: true }, () => {});
    return {
      write: (d) => { if (port.isOpen) port.write(Buffer.from(d)); },
      close: () => { if (port.isOpen) port.close(() => {}); },
      onData: (cb) => { port.on('data', cb); },
      onClose: (cb) => { port.on('close', cb); },
    };
  },
};
