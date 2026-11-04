/**
 * index.ts — production entry point.
 * Runs migrations then starts the Fastify server.
 */

import { buildApp }    from './app.js';
import { config }      from './config.js';
import { runMigrations } from './migrate.js';
import { initVapid }   from './push.js';

// 1. Run pending migrations before accepting any traffic.
console.log('[startup] Running database migrations…');
await runMigrations();

// 2. Initialize VAPID keys (generates on first run, persists in platform_settings).
console.log('[startup] Initializing VAPID keys…');
await initVapid();

// 3. Start the HTTP server.
const app = await buildApp({ startReaper: true });

try {
  await app.listen({ port: config.port, host: '0.0.0.0' });
  console.log(`\n🚀 CampusPrint backend  →  http://localhost:${config.port}`);
  console.log(`   Health check          →  http://localhost:${config.port}/health\n`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
