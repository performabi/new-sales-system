// Runs the Vercel-style API handler on a plain Node server (development and tests).
import type { IncomingMessage, ServerResponse } from 'http';

export async function runHandler(handler: (req: any, res: any) => unknown, req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url || '/', 'http://localhost');
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  const r = req as any; const s = res as any;
  r.query = Object.fromEntries(url.searchParams);
  r.query.path = decodeURI(url.pathname.replace(/^\/api\/?/, ''));
  s.status = (code: number) => { res.statusCode = code; return s; };
  s.send = (data: any) => { res.end(data); return s; };
  s.json = (data: any) => { res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(data)); return s; };
  try {
    r.body = raw ? JSON.parse(raw) : {};
  } catch {
    return s.status(400).json({ error: 'Invalid JSON' });
  }
  await handler(r, s);
}
