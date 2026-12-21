import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, loadEnv } from 'vite'

function localApiPlugin() {
  return {
    name: 'vibora-local-api',
    configureServer(server) {
      const env = loadEnv(server.config.mode, process.cwd(), '');
      Object.entries(env).forEach(([k, v]) => {
        if (process.env[k] === undefined) {
          process.env[k] = v;
        }
      });

      server.middlewares.use('/api/delete-user', async (req, res, next) => {
        if (req.url && req.url !== '/' && req.url !== '') return next();
        try {
          const { default: handler } = await import('./api/delete-user.js');
          await handler(req, res);
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: err?.message || 'Local API error' }));
        }
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), localApiPlugin()],
})
