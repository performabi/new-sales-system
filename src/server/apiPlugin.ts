// Development only: serves /api with the SAME code that runs in production.
import { loadEnv, type Plugin } from 'vite';
import { runHandler } from './nodeAdapter';

export function apiPlugin(): Plugin {
  return {
    name: 'api',
    configureServer(server) {
      const env = loadEnv(server.config.mode, process.cwd(), '');
      for (const k of ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'SERVICE_ROLE', 'APP_URL', 'BUSINESS_TZ']) {
        if (env[k] && !process.env[k]) process.env[k] = env[k]; // stays on the server, never sent to the browser
      }
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/')) return next();
        try {
          const mod = await server.ssrLoadModule('/src/server/apiHandler.ts');
          await runHandler(mod.default, req, res);
        } catch (err) {
          console.error('API error:', err);
          res.statusCode = 500;
          res.end(JSON.stringify({ error: 'Internal server error' }));
        }
      });
    },
  };
}
