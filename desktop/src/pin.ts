// Checks a PIN against the salted hashes the server sent. Same scheme as src/server/apiAuth.ts.
import crypto from 'node:crypto';

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest();
const same = (a: Buffer, b: Buffer) => a.length === b.length && crypto.timingSafeEqual(a, b);

export function pinMatches(pin: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  if (!stored.includes('$')) return same(sha(pin), Buffer.from(stored, 'hex'));
  const [scheme, salt, digest] = stored.split('$');
  if (scheme !== 'sha256' || !digest) return false;
  let b: Buffer = Buffer.from(`${salt}:${pin}`, 'utf8');
  for (let i = 0; i < 1000; i++) b = sha(b);
  return same(b, Buffer.from(digest, 'hex'));
}
