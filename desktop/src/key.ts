// The storage key is random, made once, and wrapped by Windows so that only this
// Windows user on this computer can open it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';

export function storageKey(dir: string): Buffer {
  if (!app.isPackaged && process.platform === 'linux') safeStorage.setUsePlainTextEncryption(true); // development only
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows could not protect the sales data on this computer.');
  const file = path.join(dir, 'till.key');
  if (fs.existsSync(file)) return Buffer.from(safeStorage.decryptString(fs.readFileSync(file)), 'base64');
  if (fs.existsSync(path.join(dir, 'till.db'))) throw new Error('The key for the saved sales is missing. Do not delete anything: contact support.');
  const key = crypto.randomBytes(32);
  fs.writeFileSync(file, safeStorage.encryptString(key.toString('base64')), { mode: 0o600, flag: 'wx' });
  return key;
}
