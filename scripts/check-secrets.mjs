// Runs after every build. Stops it if a server key could reach a browser or the till installer.
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const problems = [];
const env = { ...process.env };
for (const f of ['.env', '.env.local', '.env.production', '.env.production.local']) {
  const p = path.join(root, f);
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*["']?([^"'\s]+)/.exec(line);
    if (m) env[m[1]] ??= m[2];
  }
}
const isServiceKey = (v) => {
  if (/^sb_secret_/.test(v)) return true;
  try { return JSON.parse(Buffer.from(v.split('.')[1], 'base64url')).role === 'service_role'; } catch { return false; }
};
// Anything named VITE_... is published by Vite
for (const [k, v] of Object.entries(env)) if (k.startsWith('VITE_') && v && isServiceKey(v)) problems.push(`${k} holds the service key. Names starting VITE_ are public. Rename it to SERVICE_ROLE and replace the key.`);

const secrets = Object.entries(env).filter(([k, v]) => v && v.length >= 20 && !k.startsWith('VITE_') && /SERVICE_ROLE|SECRET|PASSWORD|DATABASE_URL|PRIVATE/.test(k));
const scan = (dir) => {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!e.isFile()) continue;
    const file = path.join(e.parentPath, e.name); const text = fs.readFileSync(file, 'latin1'); const shown = path.relative(root, file);
    if (e.name.startsWith('.env')) problems.push(`${shown} should not be in a build`);
    for (const [k, v] of secrets) if (text.includes(v)) problems.push(`${shown} contains the value of ${k}`);
    for (const t of text.match(/eyJ[\w-]+\.[\w-]+\.[\w-]+|sb_secret_\w+/g) || []) if (isServiceKey(t)) problems.push(`${shown} contains a Supabase service key`);
  }
};
['dist', 'desktop/ui', 'desktop/build'].forEach((d) => scan(path.join(root, d)));

if (problems.length) { console.error(`\nBuild stopped: a secret would be published.\n- ${[...new Set(problems)].join('\n- ')}\n`); process.exit(1); }
console.log('Secrets check passed.');
