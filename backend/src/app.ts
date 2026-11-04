/**
 * app.ts — Fastify application factory.
 * Imported by index.ts (production) and smoke.ts (tests) separately.
 */

import Fastify           from 'fastify';
import cors              from '@fastify/cors';
import cookie            from '@fastify/cookie';
import compress          from '@fastify/compress';
import multipart         from '@fastify/multipart';
import { config }        from './config.js';
import { authRoutes }    from './routes/authRoutes.js';
import { ordersRoutes }  from './routes/ordersRoutes.js';
import { agentRoutes }   from './routes/agentRoutes.js';
import { managerRoutes } from './routes/managerRoutes.js';
import { shopRoutes }    from './routes/shopRoutes.js';
import { pushRoutes }    from './routes/pushRoutes.js';
import { webhookRoutes } from './routes/webhookRoutes.js';
import { adminRoutes }   from './routes/adminRoutes.js';
import { startReaper, stopReaper } from './reaper.js';
import { startRetention, stopRetention } from './retention.js';

export async function buildApp(opts: { startReaper?: boolean } = {}) {
  const app = Fastify({
    logger: { level: config.isDev ? 'warn' : 'info' },
    // Trust X-Forwarded-* headers from a reverse proxy (Caddy/nginx)
    trustProxy: config.isProd,
  });

  // CORS — in production restrict to frontend domain only
  await app.register(cors, {
    origin:      config.isProd ? config.frontendUrl : true,
    credentials: true,
  });

  // Cookie plugin — required for HttpOnly session cookies
  await app.register(cookie);

  // Response compression (gzip/brotli/deflate) for JSON payloads > 1KB
  await app.register(compress, { global: true, threshold: 1024 });

  await app.register(multipart, {
    limits: {
      fileSize: 20 * 1024 * 1024, // 20 MB per file
      files:    50,               // max 50 files per request
    },
  });

  // Health check (unauthenticated — useful for uptime monitors)
  app.get('/health', async () => ({
    ok:      true,
    service: 'campusprint-backend',
    ts:      Date.now(),
  }));

  // All route groups
  await app.register(authRoutes);
  await app.register(ordersRoutes);
  await app.register(agentRoutes);
  await app.register(managerRoutes);
  await app.register(shopRoutes);
  await app.register(pushRoutes);
  await app.register(webhookRoutes);
  await app.register(adminRoutes);

  // Reaper + Retention — disabled in smoke tests (they manage timing manually)
  if (opts.startReaper !== false) {
    startReaper();
    startRetention();
    app.addHook('onClose', async () => {
      stopReaper();
      stopRetention();
    });
  }

  return app;
}
