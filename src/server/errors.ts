import { getAdminClient, type AuthEnv } from './apiAuth.js';

/** Keeps a record of every server fault, and tells the team once a day per fault if a webhook is set. */
export async function recordError(env: AuthEnv, schema: string, route: string, message: string) {
  try {
    const { data: first } = await getAdminClient(env, 'public').rpc('log_server_error', { p_schema: schema === 'public' ? '' : schema, p_route: route, p_message: message });
    const hook = process.env.ERROR_ALERT_URL;
    if (first && hook?.startsWith('https://')) {
      const text = `Performa sales system: ${message} (${route})`;
      await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, content: text }), signal: AbortSignal.timeout(4000) });
    }
  } catch (e) { console.error('Error log:', (e as Error).message); }
}
