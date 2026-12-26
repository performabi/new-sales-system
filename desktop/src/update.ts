// Till updates. The team publishes a version, a link and the file's checksum in
// the admin area. A download that does not match the checksum is never run.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface Release { version: string; url: string; sha512: string; notes?: string }

export function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

const MAX = 400 * 1024 * 1024;

/** Downloads and checks the installer. Returns its path, or throws with a plain reason. */
export async function download(r: Release, dir: string, get: typeof fetch = fetch): Promise<string> {
  if (!/^https:\/\//.test(r.url) || !/^[0-9a-f]{128}$/.test(r.sha512)) throw new Error('The update settings are not valid');
  const file = path.join(dir, `Performa-Till-Setup-${r.version.replace(/[^0-9.]/g, '')}.exe`);
  const res = await get(r.url, { signal: AbortSignal.timeout(30 * 60_000) }).catch(() => null);
  if (!res?.ok || !res.body) throw new Error('The update could not be downloaded. Check the internet and try again.');
  const hash = crypto.createHash('sha512');
  const out = await fs.promises.open(file, 'w');
  let size = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > MAX) throw new Error('The update file is too large');
      hash.update(chunk);
      await out.write(chunk);
    }
  } catch (e) { await out.close(); await fs.promises.rm(file, { force: true }); throw new Error((e as Error).message.includes('too large') ? (e as Error).message : 'The download was interrupted. Try again.', { cause: e }); }
  await out.close();
  if (hash.digest('hex') !== r.sha512) {
    await fs.promises.rm(file, { force: true });
    throw new Error('The downloaded file is not the one Performa BI published, so it was deleted.');
  }
  return file;
}
