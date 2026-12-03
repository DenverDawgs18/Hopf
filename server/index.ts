/**
 * One Node process, one port: serves the frontend (Vite middleware in dev,
 * built files in prod) and the WebSocket relay at /ws.
 */
import express from 'express';
import { createServer, type Server } from 'node:http';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRelay } from './relay.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export interface StartOptions {
  port?: number;
  dev?: boolean;
  host?: string;
}

export interface RunningServer {
  server: Server;
  port: number;
  setPublicUrl(url: string | null): void;
  close(): Promise<void>;
}

export async function startServer(opts: StartOptions = {}): Promise<RunningServer> {
  const port = opts.port ?? Number(process.env.PORT ?? 5173);
  const host = opts.host ?? process.env.HOST ?? '0.0.0.0';
  const dev = opts.dev ?? false;
  let publicUrl: string | null = process.env.PUBLIC_URL?.replace(/\/$/, '') || null;

  const app = express();
  const server = createServer(app);
  const relay = createRelay();

  app.disable('x-powered-by');
  app.get('/api/config', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ publicUrl });
  });
  app.get('/api/rooms', (_req, res) => {
    res.set('Cache-Control', 'no-store').json(relay.listRooms());
  });

  // Pretty route: /phone → phone.html
  app.use((req, _res, next) => {
    if (req.path === '/phone' || req.path === '/phone/') {
      req.url = '/phone.html' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
    }
    next();
  });

  if (dev) {
    const { createServer: createVite } = await import('vite');
    const vite = await createVite({
      configFile: path.join(root, 'vite.config.ts'),
      server: { middlewareMode: true, hmr: { server } },
      appType: 'mpa',
    });
    app.use(vite.middlewares);
  } else {
    const dist = path.join(root, 'dist');
    if (!existsSync(path.join(dist, 'index.html'))) {
      throw new Error('dist/ not found — run `npm run build` first (or use `npm run dev`).');
    }
    app.use(express.static(dist, { index: 'index.html', maxAge: '1h', setHeaders: (res, p) => {
      if (p.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    } }));
  }

  server.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url ?? '/', 'http://x');
    if (pathname === '/ws') relay.handleUpgrade(req, socket, head);
    // Other upgrades (Vite HMR) are handled by Vite's own listener.
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  return {
    server,
    port,
    setPublicUrl(url) {
      publicUrl = url ? url.replace(/\/$/, '') : null;
    },
    close: () =>
      new Promise<void>((resolve) => {
        relay.close();
        server.close(() => resolve());
      }),
  };
}

// Run directly: `tsx server/index.ts [--dev]`
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const dev = process.argv.includes('--dev');
  startServer({ dev })
    .then(({ port }) => {
      console.log(`\n  Hopf Window ${dev ? '(dev)' : ''} running`);
      console.log(`  Display:  http://localhost:${port}/`);
      console.log(`  Phone:    needs HTTPS — run \`npm run tunnel\` (or test with \`npm run sim\`)\n`);
    })
    .catch((err) => {
      console.error(err.message ?? err);
      process.exit(1);
    });
}
