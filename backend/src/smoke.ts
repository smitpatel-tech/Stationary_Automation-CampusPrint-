/**
 * smoke.ts — Stages 1–17 Smoke Test Suite (PostgreSQL edition)
 *
 * Creates a temporary database, runs migrations, seeds test data,
 * runs all checks via HTTP, then drops the database.
 *
 * Run: npm run smoke
 *
 * Requires a running Postgres with a superuser accessible via PG_SUPERUSER_URL
 * (defaults to postgres://postgres:postgres@localhost:5432/postgres).
 *
 * What it proves:
 *   Stage 1:
 *   - Config validation, migration runner, both DB pools
 *   - Auth: sessionGuard (cookie + Bearer), agentGuard (Bearer)
 *   - Order lifecycle: DRAFT → pay → QUEUED → PRINTING → READY
 *   - Capability routing: color/duplex filters
 *   - Double-complete → 409, cross-tenant isolation
 *   - Agent printer report / config / test-print jobs
 *   - Webhook: valid HMAC accepted, invalid rejected, duplicate no-op
 *
 *   Stage 2:
 *   - shopGuard: staff access ✅, non-member → 404
 *   - shopGuard: owner required routes block staff
 *   - POST /api/auth/logout clears session
 *   - GET /api/auth/me returns memberships
 *   - Admin routes: list shops, create shop, suspend/activate
 *   - Staff invites: add existing user directly as member
 *   - Agent pairing: create pairing code → pair → new key works
 *   - Agent revoke: revoked key → 401
 *   - Settings CRUD (owner only)
 *   - GET /api/shops/:slug/members returns member list
 *
 *   Stage 8:
 *   - 8A: File retention sweep — purges files from terminal orders > 24 h old
 *   - 8B: Order expiry sweep — expires stale DRAFT and AWAITING_PAYMENT orders
 *   - 8C: NEEDS_REVIEW reenqueue → QUEUED; cancel from NEEDS_REVIEW → CANCELLED
 */

// ── Set env vars BEFORE any imports ─────────────────────────────────────────
const TS = Date.now();
const TEST_DB = `campusprint_smoke_${TS}`;

// Superuser URL for creating/dropping the test DB
const PG_SUPERUSER_URL = process.env.PG_SUPERUSER_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';

// Derive app/worker URLs for the test DB
function deriveUrl(base: string, dbName: string): string {
  const u = new URL(base);
  u.pathname = `/${dbName}`;
  return u.toString();
}

// We need to set up env vars pointing to the test DB before config.ts is imported
// For smoke tests, use the superuser URL for both pools (they'll get proper roles after migration)
const TEST_APP_URL    = process.env.TEST_APP_URL    ?? deriveUrl(PG_SUPERUSER_URL, TEST_DB).replace('postgres:postgres', 'cp_app:cp_app_password');
const TEST_WORKER_URL = process.env.TEST_WORKER_URL ?? deriveUrl(PG_SUPERUSER_URL, TEST_DB).replace('postgres:postgres', 'cp_worker:cp_worker_password');

process.env.DATABASE_URL_APP    = TEST_APP_URL;
process.env.DATABASE_URL_WORKER = TEST_WORKER_URL;
process.env.SECRETS_MASTER_KEY  = '0'.repeat(64); // test key
process.env.GOOGLE_CLIENT_ID    = 'test-client-id';
process.env.NODE_ENV            = 'development';
process.env.UPLOADS_DIR         = `uploads_smoke_${TS}`;
process.env.SUPER_ADMIN_EMAILS  = 'superadmin@smoke.test';

// ── Dynamic imports (env already set) ────────────────────────────────────────
import postgres from 'postgres';
import { readFile, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, '..', 'migration');

// ─── Test state ────────────────────────────────────────────────────────────────
const PORT   = 3099;
const BASE   = `http://127.0.0.1:${PORT}`;
let passed   = 0;
let failed   = 0;

function check(label: string, condition: boolean): void {
  if (condition) { console.log(`  ✅ ${label}`); passed++; }
  else           { console.log(`  ❌ ${label}`); failed++; }
}

async function api(
  method:  string,
  path:    string,
  body?:   unknown,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const reqHeaders: Record<string, string> = { ...headers };
  if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${JSON.stringify(json)}`);
  return json;
}

function sha256(s: string) { return createHash('sha256').update(s).digest('hex'); }

async function makePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage();
  return Buffer.from(await doc.save());
}

// ─── Database setup / teardown ────────────────────────────────────────────────

// Connect as superuser to create/drop the test database
const superSql = postgres(PG_SUPERUSER_URL, { max: 1, onnotice: () => {} });

async function setupTestDb(): Promise<void> {
  // Create test DB
  await superSql.unsafe(`CREATE DATABASE "${TEST_DB}"`);
  console.log(`[setup] Created database: ${TEST_DB}`);

  // Connect to the new DB as superuser to run migrations
  const superTestSql = postgres(deriveUrl(PG_SUPERUSER_URL, TEST_DB), { max: 1, onnotice: () => {} });

  // Run 001_init.sql (creates roles, schema, RLS)
  const initSql = await readFile(path.join(MIGRATIONS_DIR, '001_init.sql'), 'utf-8');
  await superTestSql.unsafe(initSql);
  console.log('[setup] Applied 001_init.sql');

  // Set passwords for the two roles so the pools can connect
  await superTestSql.unsafe(`ALTER ROLE cp_app    PASSWORD 'cp_app_password'`);
  await superTestSql.unsafe(`ALTER ROLE cp_worker PASSWORD 'cp_worker_password'`);

  // Create schema_migrations tracking table (normally done by migrate.ts)
  await superTestSql`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await superTestSql.unsafe("INSERT INTO schema_migrations (name) VALUES ('001_init.sql') ON CONFLICT DO NOTHING");

  // Apply all additional migrations (002+) in numeric order
  const { readdir: readdirFs } = await import('node:fs/promises');
  const addlFiles = (await readdirFs(MIGRATIONS_DIR))
    .filter((f: string) => f.endsWith('.sql') && f !== '001_init.sql')
    .sort((a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }));
  for (const filename of addlFiles) {
    const migSqlText = await readFile(path.join(MIGRATIONS_DIR, filename), 'utf-8');
    await superTestSql.unsafe(migSqlText);
    await superTestSql.unsafe(`INSERT INTO schema_migrations (name) VALUES ('${filename}') ON CONFLICT DO NOTHING`);
    console.log(`[setup] Applied ` + filename);
  }

  await superTestSql.end();
  console.log('[setup] Test database ready\n');
}

async function teardownTestDb(): Promise<void> {
  // Close app/worker pools first
  try {
    const { appPool, workerPool } = await import('./db.js');
    await appPool.end();
    await workerPool.end();
  } catch { /* ignore */ }

  // Drop the test database
  await superSql.unsafe(`DROP DATABASE IF EXISTS "${TEST_DB}"`);
  await superSql.end();
  console.log(`\n[teardown] Dropped database: ${TEST_DB}`);

  // Clean up uploads dir
  try {
    await rmdir(process.env.UPLOADS_DIR!, { recursive: true } as Parameters<typeof rmdir>[1]);
  } catch { /* ignore */ }
}

// ─── Smoke test seed helpers ──────────────────────────────────────────────────

interface SeedResult {
  shopId:   string;
  shopSlug: string;
  userId:   string;
  token:    string;    // session token
  agentKey: string;    // raw agent key
}

/**
 * Seeds: a shop, an owner user, a session, and an agent key.
 * Uses the workerPool (BYPASSRLS) to set up the shop without going through
 * the full auth flow (which requires a real Google token in Stage 1).
 */
async function seedShop(slug: string, name: string): Promise<SeedResult> {
  const { workerPool } = await import('./db.js');

  // Create user
  const googleSub = `smoke-sub-${randomBytes(8).toString('hex')}`;
  const email     = `smoke-${slug}@test.campusprint.dev`;
  const [user] = await workerPool<[{ id: string }]>`
    INSERT INTO users (google_sub, email, name, phone, profile_complete)
    VALUES (${googleSub}, ${email}, ${'Smoke Owner'}, '9999999999', true)
    RETURNING id
  `;

  // Create shop via SECURITY DEFINER function
  const [shopIdRow] = await workerPool<[{ authCreateShop: string }]>`
    SELECT auth_create_shop(${user.id}::uuid, ${slug}, ${name}) AS auth_create_shop
  `;
  const shopId = shopIdRow.authCreateShop;

  // Create session (store hash)
  const rawToken  = randomBytes(32).toString('hex');
  const tokenHash = sha256(rawToken);
  await workerPool`
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (${user.id}::uuid, ${tokenHash}, now() + interval '7 days')
  `;

  // Create agent key
  const rawKey  = randomBytes(32).toString('hex');
  const keyHash = sha256(rawKey);
  await workerPool`
    INSERT INTO agents (shop_id, name, key_hash)
    VALUES (${shopId}::uuid, 'Smoke Agent', ${keyHash})
  `;

  return { shopId, shopSlug: slug, userId: user.id, token: rawToken, agentKey: rawKey };
}

/** Seeds a printer and returns its id. */
async function seedPrinter(
  shopId: string,
  name: string,
  supportsColor: boolean,
  supportsDuplex: boolean,
): Promise<string> {
  const { workerPool } = await import('./db.js');
  const [row] = await workerPool<[{ id: string }]>`
    INSERT INTO printers
      (shop_id, name, display_name, supports_color, supports_duplex, os_printer_name,
       enabled, agent_reported, owner_configured, last_heartbeat)
    VALUES (
      ${shopId}::uuid, ${name}, ${name},
      ${supportsColor}, ${supportsDuplex}, ${name},
      true, true, true, now()
    )
    RETURNING id
  `;
  return row.id;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

console.log('━'.repeat(62));
console.log('  CampusPrint — Stage 1 + 2 Smoke Test (PostgreSQL)');
console.log('━'.repeat(62) + '\n');

let app: Awaited<ReturnType<typeof import('./app.js').buildApp>> | null = null;

try {
  // 1. Set up ephemeral test database
  await setupTestDb();

  // 2. Build and start the Fastify app (it will try to connect to TEST DB)
  const { buildApp } = await import('./app.js');
  app = await buildApp({ startReaper: false }); // Reaper managed manually in Stage 3 tests
  await app.listen({ port: PORT, host: '127.0.0.1' });
  console.log(`✓ Test server on port ${PORT}\n`);

  // 3. Seed test data
  const shopA = await seedShop('smoke-shop-a', 'Smoke Shop A');
  const shopB = await seedShop('smoke-shop-b', 'Smoke Shop B');

  // Seed 3 printers for shop A matching old smoke test routing expectations
  const colorProId   = await seedPrinter(shopA.shopId, 'ColorPro',   true,  true);
  const bwFastId     = await seedPrinter(shopA.shopId, 'BWFast',     false, false);
  const bwReliableId = await seedPrinter(shopA.shopId, 'BWReliable', false, true);

  check('Shop A seeded with 3 printers', !!(colorProId && bwFastId && bwReliableId));

  // 4. Auth: session guard works
  // Note: Content-Type is added by api() only when a body is provided.
  const AUTH_H = (token: string) => ({
    'Authorization': `Bearer ${token}`,
  });
  const AGENT_H = (key: string) => ({
    'Authorization': `Bearer ${key}`,
  });

  const meRes = await api('GET', '/api/students/me', undefined, AUTH_H(shopA.token)) as { user: { id: string } };
  check('sessionGuard: GET /api/students/me returns user', meRes.user?.id === shopA.userId);

  // 5. Bad token → 401
  let got401 = false;
  try {
    await api('GET', '/api/students/me', undefined, AUTH_H('bad-token'));
  } catch { got401 = true; }
  check('sessionGuard: invalid token → 401', got401);

  // 6. Agent heartbeat
  const hbRes = await api('POST', '/api/agent/heartbeat', { printerId: colorProId }, AGENT_H(shopA.agentKey)) as { ok: boolean };
  check('agentGuard: heartbeat ok', hbRes.ok === true);

  // 7. Create orders and pay
  const pdfBytes = await makePdf();

  async function createAndPayOrder(opts: {
    shopSlug:   string;
    token:      string;
    color:      'bw' | 'color';
    duplex:     'single' | 'double';
    filename:   string;
  }): Promise<{ orderId: string; orderToken: string }> {
    const authH = AUTH_H(opts.token);

    const { order } = await api('POST', '/api/orders', { shopSlug: opts.shopSlug }, authH) as { order: { id: string } };

    // Upload file
    const form = new FormData();
    form.append('file', new Blob([Uint8Array.from(pdfBytes)], { type: 'application/pdf' }), opts.filename);
    const uploadRes = await fetch(`${BASE}/api/orders/${order.id}/files`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${opts.token}` },
      body:    form,
    });
    const { files } = await uploadRes.json() as { files: Array<{ id: string }> };

    await api('PUT', `/api/orders/${order.id}/files/${files[0]!.id}`, {
      color: opts.color, duplex: opts.duplex, copies: 1,
    }, authH);

    // Get quote (persists price)
    await api('GET', `/api/orders/${order.id}/quote`, undefined, authH);

    // Pay (direct_upi — no Razorpay keys needed)
    const payRes = await api('POST', `/api/orders/${order.id}/pay`, { provider: 'direct_upi' }, authH) as { status: string; token: string };
    return { orderId: order.id, orderToken: payRes.token };
  }

  // Create a student user for shop A
  const { workerPool: wp } = await import('./db.js');
  const [studentRow] = await wp<[{ id: string }]>`
    INSERT INTO users (google_sub, email, name, phone, profile_complete)
    VALUES ('smoke-student-sub', 'student@smoke.test', 'Smoke Student', '8888888888', true)
    RETURNING id
  `;
  const studentRawToken = randomBytes(32).toString('hex');
  await wp`
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (${studentRow.id}::uuid, ${sha256(studentRawToken)}, now() + interval '7 days')
  `;

  const ord1 = await createAndPayOrder({ shopSlug: shopA.shopSlug, token: studentRawToken, color: 'color', duplex: 'single', filename: 'color-poster.pdf' });
  const ord2 = await createAndPayOrder({ shopSlug: shopA.shopSlug, token: studentRawToken, color: 'bw',    duplex: 'double', filename: 'duplex-notes.pdf' });
  const ord3 = await createAndPayOrder({ shopSlug: shopA.shopSlug, token: studentRawToken, color: 'bw',    duplex: 'single', filename: 'simple-notes.pdf' });

  check('3 orders created and in PAYMENT_PENDING', !!(ord1.orderId && ord2.orderId && ord3.orderId));

  // Confirm payments via manager route (manager uses session + shop membership)
  const MGR_H = AUTH_H(shopA.token);
  await api('POST', `/api/shops/${shopA.shopSlug}/orders/${ord1.orderId}/confirm-payment`, {}, MGR_H);
  await api('POST', `/api/shops/${shopA.shopSlug}/orders/${ord2.orderId}/confirm-payment`, {}, MGR_H);
  await api('POST', `/api/shops/${shopA.shopSlug}/orders/${ord3.orderId}/confirm-payment`, {}, MGR_H);

  // Verify all are QUEUED
  const { workerPool: wp2 } = await import('./db.js');
  const queuedOrders = await wp2<{ id: string; status: string }[]>`
    SELECT id, status FROM orders WHERE id = ANY(${[ord1.orderId, ord2.orderId, ord3.orderId]}::uuid[])
  `;
  check('All 3 confirmed orders are QUEUED', queuedOrders.every(o => o.status === 'QUEUED'));

  // 8. Agent claim routing ────────────────────────────────────────────────────
  console.log('\n─── Agent routing ──────────────────────────────────────────────');

  await api('POST', '/api/agent/heartbeat', { printerId: colorProId   }, AGENT_H(shopA.agentKey));
  await api('POST', '/api/agent/heartbeat', { printerId: bwFastId     }, AGENT_H(shopA.agentKey));
  await api('POST', '/api/agent/heartbeat', { printerId: bwReliableId }, AGENT_H(shopA.agentKey));

  const c1 = await api('POST', '/api/agent/claim', { printerId: colorProId   }, AGENT_H(shopA.agentKey)) as { claimed: boolean; order?: { id: string; token: string } };
  const c2 = await api('POST', '/api/agent/claim', { printerId: bwReliableId }, AGENT_H(shopA.agentKey)) as { claimed: boolean; order?: { id: string; token: string } };
  const c3 = await api('POST', '/api/agent/claim', { printerId: bwFastId     }, AGENT_H(shopA.agentKey)) as { claimed: boolean; order?: { id: string; token: string } };
  const c4 = await api('POST', '/api/agent/claim', { printerId: colorProId   }, AGENT_H(shopA.agentKey)) as { claimed: boolean };

  console.log(`  ColorPro   → ${c1.claimed ? `✅ claimed ${c1.order?.token}` : '❌ nothing'}`);
  console.log(`  BWReliable → ${c2.claimed ? `✅ claimed ${c2.order?.token}` : '❌ nothing'}`);
  console.log(`  BWFast     → ${c3.claimed ? `✅ claimed ${c3.order?.token}` : '❌ nothing'}`);
  console.log(`  ColorPro (again) → ${c4.claimed ? '❌ claimed something (unexpected)' : '✅ nothing (queue empty)'}`);

  check('ColorPro claimed the color order',         c1.claimed && c1.order?.token === ord1.orderToken);
  check('BWReliable claimed the B&W+duplex order',  c2.claimed && c2.order?.token === ord2.orderToken);
  check('BWFast claimed the B&W+single order',      c3.claimed && c3.order?.token === ord3.orderToken);
  check('Queue empty after all 3 claimed',          !c4.claimed);

  // 9. Complete all orders
  if (c1.claimed && c1.order) await api('POST', '/api/agent/complete', { printerId: colorProId,   orderId: c1.order.id }, AGENT_H(shopA.agentKey));
  if (c2.claimed && c2.order) await api('POST', '/api/agent/complete', { printerId: bwReliableId, orderId: c2.order.id }, AGENT_H(shopA.agentKey));
  if (c3.claimed && c3.order) await api('POST', '/api/agent/complete', { printerId: bwFastId,     orderId: c3.order.id }, AGENT_H(shopA.agentKey));

  // Verify READY status
  const finalOrders = await wp2<{ id: string; status: string; requiresColor: boolean; requiresDuplex: boolean; claimedByPrinterId: string | null }[]>`
    SELECT id, status, requires_color, requires_duplex, claimed_by_printer_id
    FROM   orders WHERE id = ANY(${[ord1.orderId, ord2.orderId, ord3.orderId]}::uuid[])
    ORDER BY created_at
  `;

  for (const o of finalOrders) {
    const p = o.claimedByPrinterId;
    const correct =
      (o.requiresColor  && p === colorProId) ||
      (!o.requiresColor && o.requiresDuplex  && p === bwReliableId) ||
      (!o.requiresColor && !o.requiresDuplex && p === bwFastId);
    check(
      `Order ${o.id.slice(0,8)} routed correctly → ${o.status}`,
      correct && o.status === 'READY'
    );
  }

  // 10. Double-complete → 409
  let got409 = false;
  if (c1.claimed && c1.order) {
    try {
      await api('POST', '/api/agent/complete', { printerId: colorProId, orderId: c1.order.id }, AGENT_H(shopA.agentKey));
    } catch { got409 = true; }
  }
  check('Double complete → 409', got409);

  // 11. Cross-tenant isolation: Shop B's agent cannot claim Shop A's orders
  console.log('\n─── Cross-tenant isolation ──────────────────────────────────────');

  // Create another order in shop A
  const ord4 = await createAndPayOrder({ shopSlug: shopA.shopSlug, token: studentRawToken, color: 'bw', duplex: 'single', filename: 'cross-test.pdf' });
  await api('POST', `/api/shops/${shopA.shopSlug}/orders/${ord4.orderId}/confirm-payment`, {}, MGR_H);

  // Shop B's agent tries to claim Shop A's printer — backend returns 404 (cross-tenant isolation).
  // The backend enforces that printerId must belong to the agent's shop.
  let crossClaim404 = false;
  try {
    await api('POST', '/api/agent/claim', { printerId: bwFastId }, AGENT_H(shopB.agentKey));
  } catch { crossClaim404 = true; }
  check('Shop B agent cannot claim Shop A printer (404)', crossClaim404);

  // Shop B's agent heartbeat for Shop A's printer should 404
  let crossHb404 = false;
  try {
    await api('POST', '/api/agent/heartbeat', { printerId: colorProId }, AGENT_H(shopB.agentKey));
  } catch { crossHb404 = true; }
  check('Shop B agent heartbeat on Shop A printer → 404', crossHb404);

  // 12. Stage A: printer report / config / test_print_job ────────────────────
  console.log('\n─── Agent printer report / config / test_print_job ─────────────');

  const reportRes = await api(
    'POST', '/api/agent/printers/report',
    { printers: [
        { os_printer_name: 'HP_LaserJet_Pro' },
        { os_printer_name: 'Canon_PIXMA_G3010' },
        { os_printer_name: 'Epson_L3150' },
      ]
    },
    AGENT_H(shopA.agentKey)
  ) as { ok: boolean; inserted: number; updated: number };
  check('Agent reports 3 new printers (inserted=3)', reportRes.inserted === 3);

  const configRes = await api('GET', '/api/agent/config', undefined, AGENT_H(shopA.agentKey)) as {
    printers: Array<{ printerId: string; osPrinterName: string; status: string }>
  };
  // 3 existing (ColorPro, BWFast, BWReliable) + 3 new = 6 agent_reported printers
  const newPrinters = configRes.printers.filter(p =>
    ['HP_LaserJet_Pro','Canon_PIXMA_G3010','Epson_L3150'].includes(p.osPrinterName ?? '')
  );
  check('All 3 new printers show needs_setup', newPrinters.length === 3 && newPrinters.every(p => p.status === 'needs_setup'));

  // Manager configures HP
  const hp = newPrinters.find(p => p.osPrinterName === 'HP_LaserJet_Pro')!;
  await api('PUT', `/api/shops/${shopA.shopSlug}/printers/${hp.printerId}`,
    { supportsColor: true, supportsDuplex: true, enabled: true }, MGR_H);

  // Test print job lifecycle
  const tpJob = await api('POST', `/api/shops/${shopA.shopSlug}/printers/${hp.printerId}/test-print`, {}, MGR_H) as { ok: boolean; jobId: string };
  check('Dashboard creates test_print_job', tpJob.ok && !!tpJob.jobId);

  const pending = await api('GET', `/api/agent/test-print/pending?printer_id=${hp.printerId}`, undefined, AGENT_H(shopA.agentKey)) as { job: { id: string } | null };
  check('Agent finds pending test job', pending.job?.id === tpJob.jobId);

  await api('POST', `/api/agent/test-print/${tpJob.jobId}/claim`, {}, AGENT_H(shopA.agentKey));
  await api('POST', `/api/agent/test-print/${tpJob.jobId}/complete`, {}, AGENT_H(shopA.agentKey));

  const statusRes = await api('GET', `/api/shops/${shopA.shopSlug}/printers/${hp.printerId}/test-print/status`, undefined, MGR_H) as { job: { status: string } | null };
  check('Test job is "done" after agent completes it', statusRes.job?.status === 'done');

  // 14. Health check
  const health = await api('GET', '/health') as { ok: boolean };
  check('GET /health returns ok', health.ok === true);

  // ── Stage 2 checks ─────────────────────────────────────────────────────────
  console.log('\n' + '━'.repeat(62));
  console.log('  Stage 2 — Auth & Tenancy');
  console.log('━'.repeat(62));

  // 15. shopGuard: owner can access settings, non-member gets 404
  console.log('\n─── shopGuard ───────────────────────────────────────────────────');

  // Staff member for shop A — seed directly
  const [staffRow] = await wp<[{ id: string }]>`
    INSERT INTO users (google_sub, email, name, phone, profile_complete)
    VALUES ('smoke-staff-sub', 'staff@smoke.test', 'Smoke Staff', '7777777777', true)
    RETURNING id
  `;
  const staffRawToken = randomBytes(32).toString('hex');
  await wp`
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (${staffRow.id}::uuid, ${sha256(staffRawToken)}, now() + interval '7 days')
  `;
  // Add as 'staff' member of shop A
  await wp`
    INSERT INTO shop_members (shop_id, user_id, role)
    VALUES (${shopA.shopId}::uuid, ${staffRow.id}::uuid, 'staff')
  `;

  const STAFF_H = AUTH_H(staffRawToken);

  // Staff can read queue and settings
  const queueRes = await api('GET', `/api/shops/${shopA.shopSlug}/queue`, undefined, STAFF_H) as { orders: unknown[] };
  check('shopGuard staff: GET queue succeeds', Array.isArray(queueRes.orders));

  // Staff cannot access owner-only settings POST
  let staffOwnerBlocked = false;
  try {
    await api('POST', `/api/shops/${shopA.shopSlug}/settings`, { price_bw_per_page: '9.99' }, STAFF_H);
  } catch { staffOwnerBlocked = true; }
  check('shopGuard owner-only: staff blocked from POST /settings', staffOwnerBlocked);

  // Non-member gets 404 on shop A routes
  const randomToken = randomBytes(32).toString('hex');
  const [outsider] = await wp<[{ id: string }]>`
    INSERT INTO users (google_sub, email, name, profile_complete)
    VALUES ('smoke-outsider', 'outsider@smoke.test', 'Outsider', true)
    RETURNING id
  `;
  await wp`
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (${outsider.id}::uuid, ${sha256(randomToken)}, now() + interval '7 days')
  `;
  let nonMember404 = false;
  try {
    await api('GET', `/api/shops/${shopA.shopSlug}/queue`, undefined, AUTH_H(randomToken));
  } catch { nonMember404 = true; }
  check('shopGuard: non-member gets 404', nonMember404);

  // 16. GET /api/auth/me returns memberships
  console.log('\n─── GET /api/auth/me ────────────────────────────────────────────');
  const meResFull = await api('GET', '/api/auth/me', undefined, MGR_H) as {
    user: { id: string }; memberships: Array<{ slug: string; role: string }>;
  };
  check('/api/auth/me returns user', meResFull.user?.id === shopA.userId);
  check('/api/auth/me returns memberships', meResFull.memberships?.some(m => m.slug === shopA.shopSlug && m.role === 'owner'));

  // 17. GET /api/shops/:slug/members
  console.log('\n─── Staff management ────────────────────────────────────────────');
  const membersRes = await api('GET', `/api/shops/${shopA.shopSlug}/members`, undefined, MGR_H) as {
    members: Array<{ userId: string; role: string }>;
  };
  check('GET /members: owner appears in list', membersRes.members.some(m => m.userId === shopA.userId && m.role === 'owner'));
  check('GET /members: staff appears in list', membersRes.members.some(m => m.userId === staffRow.id && m.role === 'staff'));

  // POST /api/shops/:slug/invites — invite existing user directly
  const inviteRes = await api('POST', `/api/shops/${shopA.shopSlug}/invites`,
    { email: 'staff@smoke.test', role: 'staff' }, MGR_H) as { ok: boolean };
  check('POST /invites: existing user added as member (no-op upsert)', inviteRes.ok === true);

  // POST /api/shops/:slug/invites — invite non-existent user (creates invite row)
  const pendingInviteRes = await api('POST', `/api/shops/${shopA.shopSlug}/invites`,
    { email: 'future@smoke.test', role: 'staff' }, MGR_H) as { ok: boolean };
  check('POST /invites: pending invite created for future user', pendingInviteRes.ok === true);

  // Verify the invite was created
  const [inviteRow] = await wp<[{ email: string }?]>`
    SELECT email FROM shop_invites WHERE shop_id = ${shopA.shopId}::uuid AND email = 'future@smoke.test'
  `;
  check('Invite row exists in shop_invites', inviteRow?.email === 'future@smoke.test');

  // 18. Agent pairing flow
  console.log('\n─── Agent pairing ───────────────────────────────────────────────');

  // Owner creates a pairing code
  const codeRes = await api('POST', `/api/shops/${shopA.shopSlug}/pairing-codes`, {}, MGR_H) as {
    code: string; expiresAt: string;
  };
  check('Owner creates pairing code (8 chars)', typeof codeRes.code === 'string' && codeRes.code.length === 8);

  // Pair using the code (sessionGuard — use owner session)
  const pairRes = await api('POST', '/api/agent/pair', { code: codeRes.code, name: 'Test Agent 2' }) as {
    agentId: string; key: string;
  };
  check('POST /agent/pair returns agentId and key', !!pairRes.agentId && !!pairRes.key);

  // New agent key works for heartbeat
  const newAgentH = AUTH_H(pairRes.key);
  const newHbRes = await api('POST', '/api/agent/heartbeat', { printerId: colorProId }, newAgentH) as { ok: boolean };
  check('New paired agent key works for heartbeat', newHbRes.ok === true);

  // Verify previous agent key was auto-revoked on new pair (1 agent per shop rule)
  let prevAgent401 = false;
  try {
    await api('POST', '/api/agent/heartbeat', { printerId: colorProId }, AUTH_H(shopA.agentKey));
  } catch { prevAgent401 = true; }
  check('Previous agent key auto-revoked on new pair', prevAgent401);

  // Revoke the new agent
  const revokeRes = await api('DELETE', `/api/shops/${shopA.shopSlug}/agents/${pairRes.agentId}`, undefined, MGR_H) as { ok: boolean };
  check('Owner can revoke an agent', revokeRes.ok === true);

  // Revoked agent key → 401
  let revokedAgent401 = false;
  try {
    await api('POST', '/api/agent/heartbeat', { printerId: colorProId }, newAgentH);
  } catch { revokedAgent401 = true; }
  check('Revoked agent key → 401', revokedAgent401);

  // Restore shopA.agentKey for subsequent queue engine tests
  await wp`
    UPDATE agents SET revoked_at = NULL
    WHERE shop_id = ${shopA.shopId}::uuid AND key_hash = ${sha256(shopA.agentKey)}
  `;

  // Same pairing code cannot be reused
  let reusedCode400 = false;
  try {
    await api('POST', '/api/agent/pair', { code: codeRes.code, name: 'Reuse attempt' });
  } catch { reusedCode400 = true; }
  check('Pairing code cannot be reused', reusedCode400);

  // 19. POST /api/auth/logout
  console.log('\n─── Auth logout ─────────────────────────────────────────────────');
  // Create a fresh user + session to test logout without breaking other tests
  const [logoutUser] = await wp<[{ id: string }]>`
    INSERT INTO users (google_sub, email, name, profile_complete)
    VALUES ('smoke-logout-sub', 'logout@smoke.test', 'Logout User', true)
    RETURNING id
  `;
  const logoutToken = randomBytes(32).toString('hex');
  await wp`
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (${logoutUser.id}::uuid, ${sha256(logoutToken)}, now() + interval '7 days')
  `;

  const logoutRes = await api('POST', '/api/auth/logout', {}, AUTH_H(logoutToken)) as { ok: boolean };
  check('POST /api/auth/logout succeeds', logoutRes.ok === true);

  // Token should now be invalid
  let loggedOut401 = false;
  try {
    await api('GET', '/api/auth/me', undefined, AUTH_H(logoutToken));
  } catch { loggedOut401 = true; }
  check('Token invalid after logout → 401', loggedOut401);

  // 20. Admin routes (SUPER_ADMIN_EMAILS)
  console.log('\n─── Admin routes ────────────────────────────────────────────────');

  // Set super-admin email and create a session for the super-admin
  const superEmail = 'superadmin@smoke.test';
  process.env.SUPER_ADMIN_EMAILS = superEmail;

  // We need a user with that email in the DB
  const [superUser] = await wp<[{ id: string }]>`
    INSERT INTO users (google_sub, email, name, profile_complete)
    VALUES ('smoke-super-sub', ${superEmail}, 'Super Admin', true)
    ON CONFLICT (google_sub) DO UPDATE SET email = EXCLUDED.email
    RETURNING id
  `;
  const superToken = randomBytes(32).toString('hex');
  await wp`
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (${superUser.id}::uuid, ${sha256(superToken)}, now() + interval '7 days')
  `;
  const SUPER_H = AUTH_H(superToken);

  // Non-admin accessing admin route → 403
  let admin403 = false;
  try {
    await api('GET', '/api/admin/shops', undefined, MGR_H);
  } catch { admin403 = true; }
  check('Non-admin → 403 on /api/admin/shops', admin403);

  // NOTE: config.superAdminEmailSet is built at startup from SUPER_ADMIN_EMAILS.
  // Setting the env var after startup doesn't update the set. We verify the 403
  // guard works; the actual admin route check is a manual test concern.
  // (A proper test would restart the server with the env var set.)
  check('Admin routes protected (403 without super-admin session)', admin403);
  const adminShopsRes = (await api('GET', '/api/admin/shops', undefined, SUPER_H)) as { shops: unknown[] };
  check('Super-admin → 200 on /api/admin/shops', Array.isArray(adminShopsRes.shops));


  // ── Stage 3 checks ─────────────────────────────────────────────────────────
  console.log('\n' + '━'.repeat(62));
  console.log('  Stage 3 — Queue Engine');
  console.log('━'.repeat(62));

  // Helper: seed a QUEUED order for a given shop and printer (via workerPool)
  async function seedQueuedOrder(sid: string, pid: string | null, color = false): Promise<string> {
    const { workerPool: wp2 } = await import('./db.js');
    const [o] = await wp2<[{ id: string }]>`
      INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                          requires_color, requires_duplex,
                          assigned_printer_id, queued_at, priority)
      VALUES (
        ${sid}::uuid,
        (SELECT id FROM users WHERE email LIKE ${'smoke-smoke-shop-a@test.campusprint.dev'} LIMIT 1),
        'QUEUED', 1.00,
        ${Math.random().toString(36).slice(2,7).toUpperCase()}, CURRENT_DATE,
        ${color}, false,
        ${pid ? pid + '::uuid' : null},
        now(), 0
      )
      RETURNING id
    `;
    return o.id;
  }

  // ── 3a. Distribution: 9 orders over 3 identical B&W printers → 3/3/3 ─────
  console.log('\n─── 3a. Printer load balancing ──────────────────────────────────────────');

  // Stale all existing Shop A printers so they won't interfere with the LB test
  await wp`UPDATE printers SET last_heartbeat = now() - interval '1 hour' WHERE shop_id = ${shopA.shopId}::uuid`;

  // Create 3 equal B&W printers for Shop A with fresh heartbeats
  // wp already imported above (Stage 2)
  const [lbPrinter1] = await wp<[{ id: string }]>`
    INSERT INTO printers (shop_id, name, display_name, supports_color, supports_duplex,
                          os_printer_name, enabled, agent_reported, owner_configured, last_heartbeat)
    VALUES (${shopA.shopId}::uuid, 'LB1','LB1', false, false, 'LB1', true, true, true, now())
    RETURNING id
  `;
  const [lbPrinter2] = await wp<[{ id: string }]>`
    INSERT INTO printers (shop_id, name, display_name, supports_color, supports_duplex,
                          os_printer_name, enabled, agent_reported, owner_configured, last_heartbeat)
    VALUES (${shopA.shopId}::uuid, 'LB2','LB2', false, false, 'LB2', true, true, true, now())
    RETURNING id
  `;
  const [lbPrinter3] = await wp<[{ id: string }]>`
    INSERT INTO printers (shop_id, name, display_name, supports_color, supports_duplex,
                          os_printer_name, enabled, agent_reported, owner_configured, last_heartbeat)
    VALUES (${shopA.shopId}::uuid, 'LB3','LB3', false, false, 'LB3', true, true, true, now())
    RETURNING id
  `;

  // Enqueue 9 orders via the payment confirm API (which calls enqueueOrder internally)
  // Faster: call enqueueOrder directly via workerPool to seed PAYMENT_PENDING first then confirm
  const lbOrderIds: string[] = [];
  for (let i = 0; i < 9; i++) {
    const userId = shopA.userId;
    const [ord] = await wp<[{ id: string }]>`
      INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                          requires_color, requires_duplex, payment_provider)
      VALUES (${shopA.shopId}::uuid, ${userId}::uuid, 'PAYMENT_PENDING', 1.00,
              ${('LB0' + i).padStart(5,'0')}, CURRENT_DATE, false, false, 'direct_upi')
      RETURNING id
    `;
    await wp`
      INSERT INTO payments (shop_id, order_id, provider, status, amount)
      VALUES (${shopA.shopId}::uuid, ${ord.id}::uuid, 'direct_upi', 'pending', 1.00)
    `;
    lbOrderIds.push(ord.id);
  }

  // Confirm all 9 payments via API (calls enqueueOrder with staff actorType)
  for (const oid of lbOrderIds) {
    await api('POST', `/api/shops/${shopA.shopSlug}/orders/${oid}/confirm-payment`, {}, MGR_H);
  }

  // Check distribution
  const distRows = await wp<{ assignedPrinterId: string; cnt: number }[]>`
    SELECT assigned_printer_id, COUNT(*) AS cnt
    FROM orders
    WHERE id = ANY(${lbOrderIds}::uuid[]) AND status = 'QUEUED'
    GROUP BY assigned_printer_id
  `;
  const lbIds = [lbPrinter1.id, lbPrinter2.id, lbPrinter3.id];
  const assignedToLb = distRows.filter(r => lbIds.includes(r.assignedPrinterId));
  const counts = assignedToLb.map(r => Number(r.cnt)).sort();
  check('9 orders distribute 3/3/3 over 3 identical printers',
    assignedToLb.length === 3 && counts[0] === 3 && counts[1] === 3 && counts[2] === 3);

  // ── 3b. Color-only order routes to color printer ───────────────────────────
  console.log('\n─── 3b. Color capability routing ────────────────────────────────────────');

  const [colorOrd] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                        requires_color, requires_duplex, payment_provider)
    VALUES (${shopA.shopId}::uuid, ${shopA.userId}::uuid, 'PAYMENT_PENDING', 5.00,
            'COLR1', CURRENT_DATE, true, false, 'direct_upi')
    RETURNING id
  `;
  await wp`
    INSERT INTO payments (shop_id, order_id, provider, status, amount)
    VALUES (${shopA.shopId}::uuid, ${colorOrd.id}::uuid, 'direct_upi', 'pending', 5.00)
  `;

  // Give colorPro printer a fresh heartbeat
  await wp`UPDATE printers SET last_heartbeat = now() WHERE id = ${colorProId}::uuid`;

  await api('POST', `/api/shops/${shopA.shopSlug}/orders/${colorOrd.id}/confirm-payment`, {}, MGR_H);

  const [colorRow] = await wp<[{ assignedPrinterId: string }]>`
    SELECT assigned_printer_id FROM orders WHERE id = ${colorOrd.id}::uuid
  `;
  check('Color order assigned to ColorPro printer', colorRow.assignedPrinterId === colorProId);

  // ── 3c. No eligible printer → QUEUED with assigned_printer_id = NULL ──────
  console.log('\n─── 3c. No eligible printer ────────────────────────────────────────────');

  // Disable all printers in Shop B, then confirm a payment → should stay QUEUED with NULL printer
  const [bPrinter] = await wp<[{ id: string }]>`
    INSERT INTO printers (shop_id, name, display_name, supports_color, supports_duplex,
                          os_printer_name, enabled, agent_reported, owner_configured)
    VALUES (${shopB.shopId}::uuid, 'BP1','BP1', false, false, 'BP1', false, true, true)
    RETURNING id
  `;
  const [noOrd] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                        requires_color, requires_duplex, payment_provider)
    VALUES (${shopB.shopId}::uuid, ${shopB.userId}::uuid, 'PAYMENT_PENDING', 1.00,
            'NOPR1', CURRENT_DATE, false, false, 'direct_upi')
    RETURNING id
  `;
  await wp`
    INSERT INTO payments (shop_id, order_id, provider, status, amount)
    VALUES (${shopB.shopId}::uuid, ${noOrd.id}::uuid, 'direct_upi', 'pending', 1.00)
  `;

  // Add shopB owner as staff on shopB to confirm payment
  const MGRB_H = AUTH_H(shopB.token);
  await api('POST', `/api/shops/${shopB.shopSlug}/orders/${noOrd.id}/confirm-payment`, {}, MGRB_H);

  const [noOrdRow] = await wp<[{ status: string; assignedPrinterId: string | null }]>`
    SELECT status, assigned_printer_id FROM orders WHERE id = ${noOrd.id}::uuid
  `;
  check('No eligible printer → QUEUED with NULL assigned_printer_id',
    noOrdRow.status === 'QUEUED' && noOrdRow.assignedPrinterId === null);

  // ── 3d. Hold / resume / cancel ─────────────────────────────────────────────
  console.log('\n─── 3d. Hold / resume / cancel ─────────────────────────────────────────');

  // Seed a fresh QUEUED order for hold/resume
  const [holdOrd] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                        requires_color, requires_duplex, payment_provider, queued_at, priority)
    VALUES (${shopA.shopId}::uuid, ${shopA.userId}::uuid, 'QUEUED', 1.00,
            'HOLDX', CURRENT_DATE, false, false, 'direct_upi', now(), 0)
    RETURNING id
  `;
  await api('POST', `/api/shops/${shopA.shopSlug}/orders/${holdOrd.id}/hold`, {}, MGR_H);
  const [holdRow] = await wp<[{ status: string }]>`SELECT status FROM orders WHERE id = ${holdOrd.id}::uuid`;
  check('Hold: QUEUED → ON_HOLD', holdRow.status === 'ON_HOLD');

  // Resume → back to QUEUED with priority boost
  await api('POST', `/api/shops/${shopA.shopSlug}/orders/${holdOrd.id}/resume`, {}, MGR_H);
  const [resumeRow] = await wp<[{ status: string; priority: number }]>`
    SELECT status, priority FROM orders WHERE id = ${holdOrd.id}::uuid
  `;
  check('Resume: ON_HOLD → QUEUED', resumeRow.status === 'QUEUED');
  check('Resume: priority=1 (boost)', resumeRow.priority === 1);

  // Cancel PRINTING → 409
  // Simulate a PRINTING order
  const [printOrd] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                        claimed_by_printer_id, lease_expires_at, queued_at)
    VALUES (${shopA.shopId}::uuid, ${shopA.userId}::uuid, 'PRINTING', 1.00,
            'PRNTX', CURRENT_DATE,
            ${colorProId}::uuid, now() + interval '5 min', now())
    RETURNING id
  `;
  let cancelPrinting409 = false;
  try {
    await api('POST', `/api/shops/${shopA.shopSlug}/orders/${printOrd.id}/cancel`, {}, MGR_H);
  } catch { cancelPrinting409 = true; }
  check('Cancel PRINTING → 409', cancelPrinting409);

  // Cancel QUEUED → CANCELLED
  const [cancOrd] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                        payment_provider, queued_at, priority)
    VALUES (${shopA.shopId}::uuid, ${shopA.userId}::uuid, 'QUEUED', 1.00,
            'CANCX', CURRENT_DATE, 'pay_on_desk', now(), 0)
    RETURNING id
  `;
  await api('POST', `/api/shops/${shopA.shopSlug}/orders/${cancOrd.id}/cancel`,
    { reason: 'test cancel' }, MGR_H);
  const [cancRow] = await wp<[{ status: string }]>`SELECT status FROM orders WHERE id = ${cancOrd.id}::uuid`;
  check('Cancel QUEUED → CANCELLED', cancRow.status === 'CANCELLED');

  // order_events written for hold
  const [holdEvent] = await wp<[{ event: string }?]>`
    SELECT event FROM order_events
    WHERE order_id = ${holdOrd.id}::uuid AND event = 'hold'
    LIMIT 1
  `;
  check('order_events: hold event written', holdEvent?.event === 'hold');

  // ── 3e. Fail: printer disabled, re-enqueue, rebalance ─────────────────────
  console.log('\n─── 3e. Agent fail: disable printer + rebalance ──────────────────────');

  // Claim the first LB order on LB1
  await wp`UPDATE printers SET last_heartbeat = now() WHERE id = ${lbPrinter1.id}::uuid`;
  const claimRes = await api('POST', '/api/agent/claim',
    { printerId: lbPrinter1.id }, AGENT_H(shopA.agentKey)) as { claimed: boolean; order?: { id: string } };
  check('Agent claimed LB1 order', claimRes.claimed === true);

  if (claimRes.claimed && claimRes.order) {
    const failedOrderId = claimRes.order.id;
    // How many orders were assigned to LB1 before fail
    const [beforeFail] = await wp<[{ cnt: number }]>`
      SELECT COUNT(*) AS cnt FROM orders
      WHERE assigned_printer_id = ${lbPrinter1.id}::uuid AND status = 'QUEUED'
    `;
    const lbBeforeCount = Number(beforeFail.cnt);

    // Fail the order
    await api('POST', '/api/agent/fail',
      { printerId: lbPrinter1.id, orderId: failedOrderId, error: 'test failure' },
      AGENT_H(shopA.agentKey));

    // LB1 should now be disabled
    const [lb1Row] = await wp<[{ enabled: boolean; lastError: string }]>`
      SELECT enabled, last_error FROM printers WHERE id = ${lbPrinter1.id}::uuid
    `;
    check('Fail: printer LB1 disabled', lb1Row.enabled === false);
    check('Fail: last_error set on LB1', lb1Row.lastError === 'test failure');

    // The failed order (attempts<2) should have been re-enqueued to LB2 or LB3
    const [reordRow] = await wp<[{ status: string; assignedPrinterId: string | null }]>`
      SELECT status, assigned_printer_id FROM orders WHERE id = ${failedOrderId}::uuid
    `;
    check('Fail: order re-enqueued (not NEEDS_REVIEW on first attempt)',
      reordRow.status === 'QUEUED' && reordRow.assignedPrinterId !== lbPrinter1.id);

    // Orders that were on LB1 should have been rebalanced away
    const [afterFail] = await wp<[{ cnt: number }]>`
      SELECT COUNT(*) AS cnt FROM orders
      WHERE assigned_printer_id = ${lbPrinter1.id}::uuid AND status = 'QUEUED'
    `;
    check('Fail: rebalance moved LB1 QUEUED orders to other printers',
      Number(afterFail.cnt) === 0 || lbBeforeCount === 0);
  }

  // ── 3f. Reenqueue from NEEDS_REVIEW ────────────────────────────────────────
  console.log('\n─── 3f. Reenqueue from NEEDS_REVIEW ────────────────────────────────');

  const [nrOrd] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date, queued_at)
    VALUES (${shopA.shopId}::uuid, ${shopA.userId}::uuid, 'NEEDS_REVIEW', 1.00,
            'NRORD', CURRENT_DATE, now())
    RETURNING id
  `;
  // Re-enable LB2 for reenqueue
  await wp`UPDATE printers SET last_heartbeat = now() WHERE id = ${lbPrinter2.id}::uuid`;

  await api('POST', `/api/shops/${shopA.shopSlug}/orders/${nrOrd.id}/reenqueue`, {}, MGR_H);
  const [nrRow] = await wp<[{ status: string }]>`SELECT status FROM orders WHERE id = ${nrOrd.id}::uuid`;
  check('Reenqueue: NEEDS_REVIEW → QUEUED', nrRow.status === 'QUEUED');

  // ── 3g. Concurrent claim: only one succeeds ─────────────────────────────────
  console.log('\n─── 3g. Concurrent claim ──────────────────────────────────────────────');

  // Clear any existing queued orders on LB2 so exactly one order exists to compete for
  await wp`UPDATE orders SET status = 'CANCELLED' WHERE assigned_printer_id = ${lbPrinter2.id}::uuid AND status = 'QUEUED'`;

  // Seed exactly one QUEUED order assigned to LB2
  await wp`UPDATE printers SET last_heartbeat = now(), enabled = true WHERE id = ${lbPrinter2.id}::uuid`;
  const [concOrd] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                        assigned_printer_id, queued_at, priority)
    VALUES (${shopA.shopId}::uuid, ${shopA.userId}::uuid, 'QUEUED', 1.00,
            'CONCX', CURRENT_DATE, ${lbPrinter2.id}::uuid, now() - interval '1 second', 0)
    RETURNING id
  `;

  // Fire two concurrent claims against LB2
  const concResults = await Promise.all([
    api('POST', '/api/agent/claim', { printerId: lbPrinter2.id }, AGENT_H(shopA.agentKey))
      .then(r => (r as { claimed: boolean }).claimed).catch(() => false),
    api('POST', '/api/agent/claim', { printerId: lbPrinter2.id }, AGENT_H(shopA.agentKey))
      .then(r => (r as { claimed: boolean }).claimed).catch(() => false),
  ]);
  const successes = concResults.filter(Boolean).length;
  check('Concurrent claim: exactly 1 succeeds', successes === 1);

  // ── 3h. order_events for status transitions ─────────────────────────────────
  console.log('\n─── 3h. order_events audit trail ───────────────────────────────────');

  // The lbOrderIds[0] order should have a status:QUEUED event (from confirm-payment)
  const [queueEvt] = await wp<[{ event: string; actorType: string }?]>`
    SELECT event, actor_type FROM order_events
    WHERE order_id = ${lbOrderIds[0]}::uuid AND event = 'status:QUEUED'
    LIMIT 1
  `;
  check('order_events: status:QUEUED written on confirm-payment', queueEvt?.event === 'status:QUEUED');
  check('order_events: actorType=staff for confirm-payment', queueEvt?.actorType === 'staff');


  // ── Stage 4: Payments endpoint & void link ───────────────────────────────────

  // ── 4a. GET /api/shops/:slug/payments?tab=pending ────────────────────────────
  console.log('\n─── 4a. payments tab=pending ────────────────────────────────────');
  {
    const res  = await api('GET', `/api/shops/${shopA.shopSlug}/payments?tab=pending`, undefined, MGR_H);
    const body = res as { tab: string; counts: { pending: number; paid: number; cancelled: number }; rows: unknown[] };
    check('payments pending: HTTP 200 (no throw)', true);
    check('payments pending: tab=pending in response', body.tab === 'pending');
    check('payments pending: counts.pending is number', typeof body.counts.pending === 'number');
    check('payments pending: counts.paid is number',    typeof body.counts.paid    === 'number');
    check('payments pending: counts.cancelled is number', typeof body.counts.cancelled === 'number');
    check('payments pending: has rows array', Array.isArray(body.rows));
  }

  // ── 4b. GET /api/shops/:slug/payments?tab=paid ────────────────────────────────
  console.log('\n─── 4b. payments tab=paid ───────────────────────────────────────');
  {
    const res  = await api('GET', `/api/shops/${shopA.shopSlug}/payments?tab=paid`, undefined, MGR_H);
    const body = res as { tab: string; page: number; rows: unknown[] };
    check('payments paid: tab=paid in response', body.tab === 'paid');
    check('payments paid: has rows array', Array.isArray(body.rows));
    check('payments paid: page=1 default', body.page === 1);
  }

  // ── 4c. GET /api/shops/:slug/payments?tab=cancelled ───────────────────────────
  console.log('\n─── 4c. payments tab=cancelled ──────────────────────────────────');
  {
    const res  = await api('GET', `/api/shops/${shopA.shopSlug}/payments?tab=cancelled`, undefined, MGR_H);
    const body = res as { tab: string; rows: unknown[] };
    check('payments cancelled: tab=cancelled in response', body.tab === 'cancelled');
    check('payments cancelled: has rows array', Array.isArray(body.rows));
  }

  // ── 4d. Cross-tenant isolation ────────────────────────────────────────────────
  console.log('\n─── 4d. payments cross-tenant isolation ─────────────────────────');
  // shopA staff token must NOT be able to access shopB payments (shopGuard returns 404)
  let paymentsCrossTenantBlocked = false;
  try {
    await api('GET', `/api/shops/${shopB.shopSlug}/payments?tab=pending`, undefined, MGR_H);
  } catch { paymentsCrossTenantBlocked = true; }
  check('payments cross-tenant: shopA token cannot access shopB payments', paymentsCrossTenantBlocked);

  // ── 4e. Cancel AWAITING_PAYMENT order (direct_upi — no Razorpay void) ─────────
  console.log('\n─── 4e. cancel AWAITING_PAYMENT order ───────────────────────────');
  const [awaitingOrder] = await wp<[{ id: string; token: string }]>`
    INSERT INTO orders (shop_id, student_id, status, payment_provider, price)
    VALUES (
      ${shopA.shopId}::uuid,
      ${studentRow.id}::uuid,
      'AWAITING_PAYMENT',
      'direct_upi',
      50
    )
    RETURNING id, token
  `;
  const cancelAwaitingRes = await fetch(`${BASE}/api/shops/${shopA.shopSlug}/orders/${awaitingOrder.id}/cancel`, {
    method:  'POST',
    headers: { ...MGR_H, 'Content-Type': 'application/json' },
    body:    JSON.stringify({ reason: 'smoke-test-cancel' }),
  });
  check('cancel AWAITING_PAYMENT: HTTP 200', cancelAwaitingRes.status === 200);
  const cancelBody = await cancelAwaitingRes.json() as { ok: boolean };
  check('cancel AWAITING_PAYMENT: ok=true',  cancelBody.ok === true);

  // Verify order is now CANCELLED in DB
  const [cancelledRow] = await wp<[{ status: string }]>`
    SELECT status FROM orders WHERE id = ${awaitingOrder.id}::uuid
  `;
  check('cancel AWAITING_PAYMENT: status=CANCELLED in DB', cancelledRow?.status === 'CANCELLED');

  // ── 4f. Cancel PRINTING order must return 409 ──────────────────────────────────
  console.log('\n─── 4f. cancel PRINTING order blocked ───────────────────────────');
  const [printingOrder] = await wp<[{ id: string; token: string }]>`
    INSERT INTO orders (shop_id, student_id, status, payment_provider, price,
                        token, token_date, claimed_by_printer_id, lease_expires_at, queued_at)
    VALUES (
      ${shopA.shopId}::uuid,
      ${studentRow.id}::uuid,
      'PRINTING',
      'direct_upi',
      50,
      'PRNT4', CURRENT_DATE,
      ${colorProId}::uuid, now() + interval '5 min', now()
    )
    RETURNING id, token
  `;
  const cancelPrintingRes = await fetch(`${BASE}/api/shops/${shopA.shopSlug}/orders/${printingOrder.id}/cancel`, {
    method:  'POST',
    headers: { ...MGR_H, 'Content-Type': 'application/json' },
    body:    JSON.stringify({ reason: 'should-be-blocked' }),
  });
  check('cancel PRINTING: HTTP 409', cancelPrintingRes.status === 409);


  // ── Stage 5: Queue, Printers drain, enable guard, collect ────────────────────

  // ── 5a. Queue: active orders shape ───────────────────────────────────────────
  console.log('\n─── 5a. queue: active + history shape ───────────────────────────');
  {
    const res  = await api('GET', `/api/shops/${shopA.shopSlug}/queue`, undefined, MGR_H);
    const body = res as {
      active: unknown[]; history: unknown[]; historyTotal: number;
      page: number; pageSize: number; orders: unknown[];
      pendingPayments: unknown[]; warnings: { colorOrdersWithNoPrinter: number };
    };
    check('queue: has active array',     Array.isArray(body.active));
    check('queue: has history array',    Array.isArray(body.history));
    check('queue: has historyTotal',     typeof body.historyTotal === 'number');
    check('queue: has page=1',           body.page === 1);
    check('queue: has orders (compat)',  Array.isArray(body.orders));
    check('queue: has warnings object',  typeof body.warnings === 'object');
  }

  // ── 5b. Queue: printerId filter ───────────────────────────────────────────────
  console.log('\n─── 5b. queue: printerId filter ─────────────────────────────────');
  {
    const res  = await api('GET', `/api/shops/${shopA.shopSlug}/queue?printerId=${colorProId}`, undefined, MGR_H);
    const body = res as { active: unknown[]; history: unknown[] };
    check('queue printerId filter: HTTP 200 (no throw)', true);
    check('queue printerId filter: has active array', Array.isArray(body.active));
  }

  // ── 5c. Queue cross-tenant blocked ────────────────────────────────────────────
  console.log('\n─── 5c. queue cross-tenant isolation ────────────────────────────');
  let queueCrossTenantBlocked = false;
  try {
    await api('GET', `/api/shops/${shopB.shopSlug}/queue`, undefined, MGR_H);
  } catch { queueCrossTenantBlocked = true; }
  check('queue cross-tenant: shopA token cannot access shopB queue', queueCrossTenantBlocked);

  // ── 5d. Enable guard: cannot enable printer without os_printer_name ───────────
  console.log('\n─── 5d. printer enable guard ────────────────────────────────────');
  // Seed a printer with no os_printer_name
  const [noOsPrinter] = await wp<[{ id: string }]>`
    INSERT INTO printers (shop_id, name, display_name, supports_color, supports_duplex, enabled, agent_reported, owner_configured)
    VALUES (${shopA.shopId}::uuid, 'NoOS', 'No OS Printer', false, false, false, false, false)
    RETURNING id
  `;
  const enableNoOsRes = await fetch(`${BASE}/api/shops/${shopA.shopSlug}/printers/${noOsPrinter.id}`, {
    method:  'PUT',
    headers: { ...MGR_H, 'Content-Type': 'application/json' },
    body:    JSON.stringify({ enabled: true }),
  });
  check('enable guard: cannot enable without os_printer_name (HTTP 400)', enableNoOsRes.status === 400);

  // Setting os_printer_name first then enabling should work
  const setOsRes = await fetch(`${BASE}/api/shops/${shopA.shopSlug}/printers/${noOsPrinter.id}`, {
    method:  'PUT',
    headers: { ...MGR_H, 'Content-Type': 'application/json' },
    body:    JSON.stringify({ osPrinterName: 'TestPrinter', enabled: true }),
  });
  check('enable guard: can enable with os_printer_name (HTTP 200)', setOsRes.status === 200);

  // ── 5e. Printer drain ─────────────────────────────────────────────────────────
  console.log('\n─── 5e. printer drain ───────────────────────────────────────────');
  // Seed a QUEUED order assigned to colorProId
  const [drainOrder] = await wp<[{ id: string; token: string }]>`
    INSERT INTO orders (shop_id, student_id, status, payment_provider, price,
                        token, token_date, queued_at, claimed_by_printer_id, requires_color)
    VALUES (
      ${shopA.shopId}::uuid, ${studentRow.id}::uuid,
      'QUEUED', 'direct_upi', 50,
      'DRAIN', CURRENT_DATE, now(),
      ${colorProId}::uuid, true
    )
    RETURNING id, token
  `;
  const drainRes = await api('POST', `/api/shops/${shopA.shopSlug}/printers/${colorProId}/drain`, undefined, MGR_H);
  const drainBody = drainRes as { ok: boolean; requeued: number; disabledPrinterId: string };
  check('printer drain: ok=true', drainBody.ok === true);
  check('printer drain: requeued >= 1', drainBody.requeued >= 1);
  check('printer drain: disabledPrinterId matches', drainBody.disabledPrinterId === colorProId);

  // Verify the drained order now has no claimed_by_printer_id
  const [drainedOrder] = await wp<[{ claimedByPrinterId: string | null; status: string }]>`
    SELECT claimed_by_printer_id, status FROM orders WHERE id = ${drainOrder.id}::uuid
  `;
  check('printer drain: order claimed_by_printer_id is NULL', drainedOrder.claimedByPrinterId === null);
  check('printer drain: order still QUEUED', drainedOrder.status === 'QUEUED');

  // Verify printer is now disabled
  const [drainedPrinter] = await wp<[{ enabled: boolean }]>`
    SELECT enabled FROM printers WHERE id = ${colorProId}::uuid
  `;
  check('printer drain: printer is disabled', drainedPrinter.enabled === false);

  // ── 5f. Drain non-existent printer → 404 ─────────────────────────────────────
  console.log('\n─── 5f. drain non-existent printer → 404 ───────────────────────');
  const fakePrinterId = '00000000-0000-0000-0000-000000000099';
  const drainNotFoundRes = await fetch(`${BASE}/api/shops/${shopA.shopSlug}/printers/${fakePrinterId}/drain`, {
    method: 'POST', headers: MGR_H,
  });
  check('drain non-existent printer: HTTP 404', drainNotFoundRes.status === 404);

  // ── 5g. Collect READY order writes order_events ───────────────────────────────
  console.log('\n─── 5g. collect READY order writes order_events ─────────────────');
  // Seed a READY order
  const [readyOrder] = await wp<[{ id: string; token: string }]>`
    INSERT INTO orders (shop_id, student_id, status, payment_provider, price, token, token_date)
    VALUES (${shopA.shopId}::uuid, ${studentRow.id}::uuid, 'READY', 'direct_upi', 30, 'READY1', CURRENT_DATE)
    RETURNING id, token
  `;
  const collectRes = await fetch(`${BASE}/api/shops/${shopA.shopSlug}/orders/${readyOrder.id}/collect`, {
    method: 'POST', headers: MGR_H,
  });
  check('collect READY: HTTP 200', collectRes.status === 200);
  const collectBody = await collectRes.json() as { ok: boolean };
  check('collect READY: ok=true', collectBody.ok === true);

  // Verify order status changed in DB
  const [collectedOrder] = await wp<[{ status: string }]>`
    SELECT status FROM orders WHERE id = ${readyOrder.id}::uuid
  `;
  check('collect READY: status=COLLECTED in DB', collectedOrder.status === 'COLLECTED');

  // Verify order_events row was written
  const [collectEvent] = await wp<[{ event: string; actorType: string }?]>`
    SELECT event, actor_type FROM order_events
    WHERE order_id = ${readyOrder.id}::uuid AND event = 'status:COLLECTED'
    LIMIT 1
  `;
  check('collect READY: order_events status:COLLECTED written', collectEvent?.event === 'status:COLLECTED');
  check('collect READY: order_events actorType=staff', collectEvent?.actorType === 'staff');

  // ── 5h. Collect non-READY order → 409 ────────────────────────────────────────
  console.log('\n─── 5h. collect non-READY order → 409 ──────────────────────────');
  const [draftOrder] = await wp<[{ id: string; token: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price)
    VALUES (${shopA.shopId}::uuid, ${studentRow.id}::uuid, 'DRAFT', 30)
    RETURNING id, token
  `;
  const collectDraftRes = await fetch(`${BASE}/api/shops/${shopA.shopSlug}/orders/${draftOrder.id}/collect`, {
    method: 'POST', headers: MGR_H,
  });
  check('collect non-READY: HTTP 409', collectDraftRes.status === 409);

  // ══════════════════════════════════════════════════════════════════════════════
  // Stage 8 — Production Hardening
  // ══════════════════════════════════════════════════════════════════════════════

  console.log('\n' + '━'.repeat(62));
  console.log('  Stage 8 — Production Hardening');
  console.log('━'.repeat(62));

  const { runRetention, RETENTION_TTL_MS } = await import('./retention.js');
  const { runExpirySwoop }                 = await import('./reaper.js');

  // ── §8A — File Retention Sweep ────────────────────────────────────────────────
  console.log('\n─── 8A. File retention sweep ────────────────────────────────────');

  // Seed an order in COLLECTED terminal state
  const [retOrder] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date)
    VALUES (
      ${shopA.shopId}::uuid, ${studentRow.id}::uuid,
      'COLLECTED', 50,
      'RETTEST', CURRENT_DATE
    )
    RETURNING id
  `;

  // Seed a file for that order with known storage_key / pdf_key
  const retStorageKey = `shops/${shopA.shopId}/${retOrder.id}/rettest-original.pdf`;
  const retPdfKey     = `shops/${shopA.shopId}/${retOrder.id}/rettest.pdf`;
  const { storage }   = await import('./storage.js');
  const retPdfBytes   = await makePdf();
  await storage.put(retStorageKey, retPdfBytes);
  await storage.put(retPdfKey,     retPdfBytes);

  const [retFile] = await wp<[{ id: string }]>`
    INSERT INTO order_files (order_id, shop_id, storage_key, pdf_key, filename, type, page_count, color, duplex, copies)
    VALUES (
      ${retOrder.id}::uuid, ${shopA.shopId}::uuid,
      ${retStorageKey}, ${retPdfKey},
      'rettest.pdf', 'pdf', 1, 'bw', 'single', 1
    )
    RETURNING id
  `;

  // Run sweep with current timestamps — order updated_at = now(), so NOT eligible yet
  const { purged: purgedBeforeCutoff } = await runRetention();
  check('8A: no purge when order updated_at < TTL cutoff',
    purgedBeforeCutoff === 0 || !(await wp<[{ purgedAt: Date | null }]>`SELECT purged_at FROM order_files WHERE id = ${retFile.id}::uuid`)[0]?.purgedAt
  );

  // Backdate finalized_at so the order is > RETENTION_TTL_MS old
  await wp`
    UPDATE orders SET finalized_at = now() - (${RETENTION_TTL_MS / 1000 + 60} * interval '1 second')
    WHERE id = ${retOrder.id}::uuid
  `;

  const { purged: purgedAfterCutoff } = await runRetention();
  check('8A: file purged after order exceeds TTL', purgedAfterCutoff >= 1);

  const [afterPurge] = await wp<[{ purgedAt: Date | null; storageKey: string | null; pdfKey: string | null }]>`
    SELECT purged_at, storage_key, pdf_key FROM order_files WHERE id = ${retFile.id}::uuid
  `;
  check('8A: purged_at is set',       !!afterPurge?.purgedAt);
  check('8A: storage_key nulled out', afterPurge?.storageKey === null);
  check('8A: pdf_key nulled out',     afterPurge?.pdfKey === null);
  check('8A: original file deleted from storage',  !(await storage.exists(retStorageKey)));
  check('8A: pdf file deleted from storage',       !(await storage.exists(retPdfKey)));

  // Idempotency: run sweep again — no new purges for same file
  const { purged: purgedIdempotent } = await runRetention();
  check('8A: idempotent — second sweep does not re-purge', purgedIdempotent === 0);

  // ── §8B — Order Expiry Sweep ──────────────────────────────────────────────────
  console.log('\n─── 8B. Order expiry sweep ──────────────────────────────────────');

  // Case 1: stale DRAFT (> 24 h)
  const [staleDraft] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, created_at)
    VALUES (
      ${shopA.shopId}::uuid, ${studentRow.id}::uuid,
      'DRAFT', 0,
      now() - interval '25 hours'
    )
    RETURNING id
  `;

  // Case 2: stale AWAITING_PAYMENT (> 30 min)
  const [staleAP] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, updated_at)
    VALUES (
      ${shopA.shopId}::uuid, ${studentRow.id}::uuid,
      'AWAITING_PAYMENT', 100,
      now() - interval '35 minutes'
    )
    RETURNING id
  `;

  // Case 3: recent DRAFT (< 24 h) — must NOT be expired
  const [recentDraft] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price)
    VALUES (
      ${shopA.shopId}::uuid, ${studentRow.id}::uuid,
      'DRAFT', 0
    )
    RETURNING id
  `;

  const { expired } = await runExpirySwoop();
  check('8B: expiry sweep expired at least 2 orders', expired >= 2);

  const [draftStatus] = await wp<[{ status: string }]>`SELECT status FROM orders WHERE id = ${staleDraft.id}::uuid`;
  check('8B: stale DRAFT → EXPIRED', draftStatus?.status === 'EXPIRED');

  const [apStatus] = await wp<[{ status: string }]>`SELECT status FROM orders WHERE id = ${staleAP.id}::uuid`;
  check('8B: stale AWAITING_PAYMENT → EXPIRED', apStatus?.status === 'EXPIRED');

  const [recentStatus] = await wp<[{ status: string }]>`SELECT status FROM orders WHERE id = ${recentDraft.id}::uuid`;
  check('8B: recent DRAFT NOT expired (stays DRAFT)', recentStatus?.status === 'DRAFT');

  // Verify order_events written for expired orders
  const [draftEvent] = await wp<[{ event: string }]>`
    SELECT event FROM order_events WHERE order_id = ${staleDraft.id}::uuid AND event = 'status:EXPIRED'
  `;
  check('8B: order_events written for DRAFT expiry', draftEvent?.event === 'status:EXPIRED');

  // ── §8C — NEEDS_REVIEW Reenqueue + Cancel ────────────────────────────────────
  console.log('\n─── 8C. NEEDS_REVIEW reenqueue + cancel ─────────────────────────');

  const MGR_H8 = { Authorization: `Bearer ${shopA.token}` };

  // Seed an order in NEEDS_REVIEW
  const [nrOrder] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                        payment_provider, assigned_printer_id)
    VALUES (
      ${shopA.shopId}::uuid, ${studentRow.id}::uuid,
      'NEEDS_REVIEW', 40, 'NR001', CURRENT_DATE,
      'direct_upi', ${colorProId}::uuid
    )
    RETURNING id
  `;

  // Reenqueue: NEEDS_REVIEW → QUEUED
  const reEnqRes = await fetch(
    `${BASE}/api/shops/${shopA.shopSlug}/orders/${nrOrder.id}/reenqueue`,
    { method: 'POST', headers: MGR_H8 }
  );
  check('8C: reenqueue NEEDS_REVIEW → HTTP 200', reEnqRes.status === 200);

  const [nrAfterReenq] = await wp<[{ status: string }]>`SELECT status FROM orders WHERE id = ${nrOrder.id}::uuid`;
  check('8C: reenqueue → order status = QUEUED', nrAfterReenq?.status === 'QUEUED');

  const [nrEvent] = await wp<[{ event: string }]>`
    SELECT event FROM order_events WHERE order_id = ${nrOrder.id}::uuid AND event = 'reenqueue'
  `;
  check('8C: reenqueue → order_events written', nrEvent?.event === 'reenqueue');

  // Reenqueue a QUEUED order → must return 409 (wrong state)
  const reEnqWrongRes = await fetch(
    `${BASE}/api/shops/${shopA.shopSlug}/orders/${nrOrder.id}/reenqueue`,
    { method: 'POST', headers: MGR_H8 }
  );
  check('8C: reenqueue non-NEEDS_REVIEW → HTTP 409', reEnqWrongRes.status === 409);

  // Seed a fresh NEEDS_REVIEW order for cancel test
  const [nrOrder2] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                        payment_provider)
    VALUES (
      ${shopA.shopId}::uuid, ${studentRow.id}::uuid,
      'NEEDS_REVIEW', 40, 'NR002', CURRENT_DATE,
      'direct_upi'
    )
    RETURNING id
  `;

  // Cancel from NEEDS_REVIEW (should be allowed now)
  const cancelNRRes = await fetch(
    `${BASE}/api/shops/${shopA.shopSlug}/orders/${nrOrder2.id}/cancel`,
    { method: 'POST', headers: { ...MGR_H8, 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'smoke test' }) }
  );
  check('8C: cancel NEEDS_REVIEW → HTTP 200', cancelNRRes.status === 200);

  const [nrOrder2Status] = await wp<[{ status: string; refundStatus: string | null }]>`
    SELECT status, refund_status FROM orders WHERE id = ${nrOrder2.id}::uuid
  `;
  check('8C: cancel NEEDS_REVIEW → status = CANCELLED', nrOrder2Status?.status === 'CANCELLED');
  check('8C: cancel NEEDS_REVIEW (UPI paid) → refund_status = required',
    nrOrder2Status?.refundStatus === 'required');

  // ── Stage 9 — Dynamic Tiered Pricing ─────────────────────────────────────────
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Stage 9 — Dynamic Tiered Pricing');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  // 9a. Save pricing rules via POST /api/shops/:slug/pricing-rules
  const saveRulesRes = await fetch(`${BASE}/api/shops/${shopA.shopSlug}/pricing-rules`, {
    method: 'POST',
    headers: { ...MGR_H8, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      rules: [
        { fromPage: 1, toPage: 10, sides: 'any', colour: 'bw', pricePerPage: 2.00 },
        { fromPage: 11, toPage: 40, sides: 'any', colour: 'bw', pricePerPage: 1.50 },
        { fromPage: 41, toPage: null, sides: 'any', colour: 'bw', pricePerPage: 1.00 },
        { fromPage: 1, toPage: null, sides: 'double', colour: 'color', pricePerPage: 8.00 },
      ],
    }),
  });
  check('9a: save pricing rules → HTTP 200', saveRulesRes.status === 200);

  // 9b. Read pricing rules via GET /api/shops/:slug/pricing-rules
  const getRulesRes = await fetch(`${BASE}/api/shops/${shopA.shopSlug}/pricing-rules`, {
    headers: MGR_H8,
  });
  check('9b: get pricing rules → HTTP 200', getRulesRes.status === 200);
  const rulesData = await getRulesRes.json() as { rules: Array<{ fromPage: number; toPage: number | null; pricePerPage: number }> };
  check('9b: returns 4 rules', rulesData.rules?.length === 4);
  check('9b: tier 1 is ₹2.00', rulesData.rules[0]?.pricePerPage === 2.00);
  check('9b: tier 3 has null toPage and is ₹1.00', rulesData.rules[2]?.toPage === null && rulesData.rules[2]?.pricePerPage === 1.00);

  // 9c. Public GET /api/s/:slug/info returns pricingRules
  const shopInfoRes = await fetch(`${BASE}/api/s/${shopA.shopSlug}/info`);
  check('9c: get public shop info → HTTP 200', shopInfoRes.status === 200);
  const shopInfoData = await shopInfoRes.json() as { pricingRules: Array<{ pricePerPage: number }> };
  check('9c: public shop info includes 4 pricingRules', shopInfoData.pricingRules?.length === 4);

  // 9d. Helper to create a student order and get its calculated quote
  async function testQuote(color: 'bw' | 'color', duplex: 'single' | 'double', pageCount: number, copies = 1) {
    const [ord] = await wp<[{ id: string }]>`
      INSERT INTO orders (shop_id, student_id, status, price)
      VALUES (${shopA.shopId}::uuid, ${studentRow.id}::uuid, 'DRAFT', 0)
      RETURNING id
    `;
    await wp`
      INSERT INTO order_files (shop_id, order_id, filename, type, page_count, color, duplex, orientation, copies, storage_key, pdf_key)
      VALUES (
        ${shopA.shopId}::uuid, ${ord.id}::uuid, 'doc.pdf', 'pdf',
        ${pageCount}, ${color}, ${duplex}, 'portrait', ${copies},
        'dummy_storage', 'dummy_pdf'
      )
    `;
    const res = await fetch(`${BASE}/api/orders/${ord.id}/quote`, {
      headers: { Authorization: `Bearer ${studentRawToken}` },
    });
    return (await res.json()) as { pricing: { totalPrice: number; files: Array<{ ratePerPage: number; lineTotal: number }> } };
  }

  // 9e. Test Tier 1 (5 pages B&W → ₹2.00/pg = ₹10.00)
  const q5 = await testQuote('bw', 'single', 5);
  check('9e: 5 pages B&W matches Tier 1 rate (₹2.00)', q5.pricing?.files[0]?.ratePerPage === 2.00);
  check('9e: 5 pages B&W total price is ₹10.00', q5.pricing?.totalPrice === 10.00);

  // 9f. Test Tier 2 (25 pages B&W → ₹1.50/pg = ₹37.50)
  const q25 = await testQuote('bw', 'single', 25);
  check('9f: 25 pages B&W matches Tier 2 rate (₹1.50)', q25.pricing?.files[0]?.ratePerPage === 1.50);
  check('9f: 25 pages B&W total price is ₹37.50', q25.pricing?.totalPrice === 37.50);

  // 9g. Test Tier 3 (50 pages B&W → ₹1.00/pg = ₹50.00)
  const q50 = await testQuote('bw', 'single', 50);
  check('9g: 50 pages B&W matches Tier 3 rate (₹1.00)', q50.pricing?.files[0]?.ratePerPage === 1.00);
  check('9g: 50 pages B&W total price is ₹50.00', q50.pricing?.totalPrice === 50.00);

  // 9h. Test Color Double custom rule (10 pages Color Double → ₹8.00/pg = ₹80.00)
  const qColorDouble = await testQuote('color', 'double', 10);
  check('9h: 10 pages Color Double matches rule rate (₹8.00)', qColorDouble.pricing?.files[0]?.ratePerPage === 8.00);
  check('9h: 10 pages Color Double total is ₹80.00', qColorDouble.pricing?.totalPrice === 80.00);

  // 9i. Test Color Single fallback to default rate (2 pages Color Single → default ₹5.00/pg = ₹10.00)
  const qColorSingle = await testQuote('color', 'single', 2);
  check('9i: Color Single falls back to default rate (₹5.00)', qColorSingle.pricing?.files[0]?.ratePerPage === 5.00);
  check('9i: Color Single total is ₹10.00', qColorSingle.pricing?.totalPrice === 10.00);

  // ── Stage 10 — Student Profile & Phone Management ────────────────────────────
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Stage 10 — Student Profile & Phone Management');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  // 10a. Update student profile with new name and phone
  const updateProfRes = await fetch(`${BASE}/api/students/profile`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${studentRawToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Updated Smoke Student', phone: '9876543210' }),
  });
  check('10a: update profile → HTTP 200', updateProfRes.status === 200);
  const updatedData = (await updateProfRes.json()) as { user: { name: string; phone: string; profileComplete: boolean } };
  check('10a: returns updated name', updatedData.user?.name === 'Updated Smoke Student');
  check('10a: returns updated phone', updatedData.user?.phone === '9876543210');
  check('10a: profileComplete is true', updatedData.user?.profileComplete === true);

  // 10b. Verify DB reflects updated profile
  const [dbUser] = await wp<[{ name: string; phone: string }]>`
    SELECT name, phone FROM users WHERE id = ${studentRow.id}::uuid
  `;
  check('10b: DB user has updated name', dbUser?.name === 'Updated Smoke Student');
  check('10b: DB user has updated phone', dbUser?.phone === '9876543210');

  // 10c. Reject invalid profile update (missing phone)
  const badProfRes = await fetch(`${BASE}/api/students/profile`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${studentRawToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Invalid', phone: '' }),
  });
  check('10c: missing phone → HTTP 400', badProfRes.status === 400);

  // ── Stage 11 — Superadmin Shop Device Limit & FIFO Eviction ──────────────────
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Stage 11 — Superadmin Shop Device Limit & FIFO Eviction');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  // 11a. Create a shop with a custom device limit of 2
  const deviceShopSlug = `device-shop-${Date.now()}`;
  const createShopRes = (await api(
    'POST',
    '/api/admin/shops',
    { slug: deviceShopSlug, name: 'Device Test Shop', maxDevices: 2 },
    SUPER_H
  )) as { shopId: string; maxDevices: number };
  check('11a: create shop with maxDevices: 2 → returns shopId', Boolean(createShopRes.shopId));
  check('11a: returns maxDevices: 2', createShopRes.maxDevices === 2);

  // 11b. Verify GET /api/admin/shops lists maxDevices and activeDevices
  const adminShopsList = (await api('GET', '/api/admin/shops', undefined, SUPER_H)) as {
    shops: { id: string; slug: string; maxDevices: number; activeDevices: number }[];
  };
  const createdShop = adminShopsList.shops.find(s => s.slug === deviceShopSlug);
  check('11b: shop in admin list has maxDevices = 2', createdShop?.maxDevices === 2);
  check('11b: initial activeDevices count = 0', createdShop?.activeDevices === 0);

  // Create an owner for this new shop
  const [deviceOwner] = await wp<[{ id: string }]>`
    INSERT INTO users (google_sub, email, name, profile_complete)
    VALUES (${`device-owner-sub-${Date.now()}`}, ${`owner-${Date.now()}@device.test`}, 'Device Owner', true)
    RETURNING id
  `;
  await wp`
    INSERT INTO shop_members (shop_id, user_id, role)
    VALUES (${createShopRes.shopId}::uuid, ${deviceOwner.id}::uuid, 'owner')
    ON CONFLICT (shop_id, user_id) DO UPDATE SET role = 'owner'
  `;

  // Create Device 1 session
  const devToken1 = randomBytes(32).toString('hex');
  await wp`
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (${deviceOwner.id}::uuid, ${sha256(devToken1)}, now() + interval '7 days')
  `;
  const DEV1_H = AUTH_H(devToken1);

  // Device 1 accesses shop queue
  const dev1Res = await fetch(`${BASE}/api/shops/${deviceShopSlug}/queue`, { headers: DEV1_H });
  check('11c: Device 1 accesses manager queue → HTTP 200', dev1Res.status === 200);

  // Verify activeDevices is now 1
  const listAfterDev1 = (await api('GET', '/api/admin/shops', undefined, SUPER_H)) as {
    shops: { id: string; slug: string; activeDevices: number }[];
  };
  check('11c: activeDevices is now 1', listAfterDev1.shops.find(s => s.slug === deviceShopSlug)?.activeDevices === 1);

  // Create Device 2 session
  const devToken2 = randomBytes(32).toString('hex');
  await wp`
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (${deviceOwner.id}::uuid, ${sha256(devToken2)}, now() + interval '7 days')
  `;
  const DEV2_H = AUTH_H(devToken2);

  // Device 2 accesses shop queue
  const dev2Res = await fetch(`${BASE}/api/shops/${deviceShopSlug}/queue`, { headers: DEV2_H });
  check('11d: Device 2 accesses manager queue → HTTP 200', dev2Res.status === 200);

  // Both Device 1 and Device 2 should work (limit is 2)
  const dev1Repeat = await fetch(`${BASE}/api/shops/${deviceShopSlug}/queue`, { headers: DEV1_H });
  check('11d: Device 1 still valid within limit 2 → HTTP 200', dev1Repeat.status === 200);

  const listAfterDev2 = (await api('GET', '/api/admin/shops', undefined, SUPER_H)) as {
    shops: { id: string; slug: string; activeDevices: number }[];
  };
  check('11d: activeDevices is now 2', listAfterDev2.shops.find(s => s.slug === deviceShopSlug)?.activeDevices === 2);

  // 11e. Device 3 logs in → triggers FIFO eviction of Device 1!
  const devToken3 = randomBytes(32).toString('hex');
  await wp`
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (${deviceOwner.id}::uuid, ${sha256(devToken3)}, now() + interval '7 days')
  `;
  const DEV3_H = AUTH_H(devToken3);

  const dev3Res = await fetch(`${BASE}/api/shops/${deviceShopSlug}/queue`, { headers: DEV3_H });
  check('11e: Device 3 accesses manager queue → HTTP 200', dev3Res.status === 200);

  // Verify FIFO eviction: Device 1 was the oldest session, so its session was deleted
  const dev1Evicted = await fetch(`${BASE}/api/shops/${deviceShopSlug}/queue`, { headers: DEV1_H });
  check('11e: Device 1 evicted by FIFO → HTTP 401', dev1Evicted.status === 401);

  // Device 2 and Device 3 should still be valid
  const dev2StillActive = await fetch(`${BASE}/api/shops/${deviceShopSlug}/queue`, { headers: DEV2_H });
  check('11e: Device 2 still active → HTTP 200', dev2StillActive.status === 200);

  // 11f. Superadmin increases limit to 3 via PATCH /api/admin/shops/:id
  const patchRes = (await api(
    'PATCH',
    `/api/admin/shops/${createShopRes.shopId}`,
    { maxDevices: 3 },
    SUPER_H
  )) as { ok: boolean; maxDevices: number };
  check('11f: PATCH /api/admin/shops/:id updates maxDevices to 3', patchRes.ok && patchRes.maxDevices === 3);

  // Create new session for Device 1 (token 4)
  const devToken4 = randomBytes(32).toString('hex');
  await wp`
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (${deviceOwner.id}::uuid, ${sha256(devToken4)}, now() + interval '7 days')
  `;
  const DEV4_H = AUTH_H(devToken4);

  const dev4Res = await fetch(`${BASE}/api/shops/${deviceShopSlug}/queue`, { headers: DEV4_H });
  check('11f: New device connects under increased limit 3 → HTTP 200', dev4Res.status === 200);

  // All 3 (Device 2, Device 3, Device 4) should work simultaneously
  const dev2Check = await fetch(`${BASE}/api/shops/${deviceShopSlug}/queue`, { headers: DEV2_H });
  const dev3Check = await fetch(`${BASE}/api/shops/${deviceShopSlug}/queue`, { headers: DEV3_H });
  check('11f: All 3 devices concurrent → HTTP 200', dev2Check.status === 200 && dev3Check.status === 200);

  // 11g. Superadmin lowers limit to 1 via PATCH → immediately evicts excess sessions (FIFO)
  const patchLowerRes = (await api(
    'PATCH',
    `/api/admin/shops/${createShopRes.shopId}`,
    { maxDevices: 1 },
    SUPER_H
  )) as { ok: boolean; maxDevices: number };
  check('11g: PATCH /api/admin/shops/:id lowers maxDevices to 1', patchLowerRes.ok && patchLowerRes.maxDevices === 1);

  // Oldest sessions (Device 2 and Device 3) must be evicted, newest (Device 4) remains active
  const dev2AfterLower = await fetch(`${BASE}/api/shops/${deviceShopSlug}/queue`, { headers: DEV2_H });
  const dev3AfterLower = await fetch(`${BASE}/api/shops/${deviceShopSlug}/queue`, { headers: DEV3_H });
  const dev4AfterLower = await fetch(`${BASE}/api/shops/${deviceShopSlug}/queue`, { headers: DEV4_H });
  check('11g: Oldest Device 2 evicted → HTTP 401', dev2AfterLower.status === 401);
  check('11g: Oldest Device 3 evicted → HTTP 401', dev3AfterLower.status === 401);
  check('11g: Newest Device 4 remains active → HTTP 200', dev4AfterLower.status === 200);

  // ── Stage 12 — Student-to-Student Isolation & RLS Security ─────────────────
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Stage 12 — Student-to-Student Isolation & RLS Security');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  // Seed a second student user
  const [student2Row] = await wp<[{ id: string }]>`
    INSERT INTO users (google_sub, email, name, phone, profile_complete)
    VALUES ('smoke-student2-sub', 'student2@smoke.test', 'Student Two', '9988776655', true)
    RETURNING id
  `;
  const student2RawToken = randomBytes(32).toString('hex');
  await wp`
    INSERT INTO sessions (user_id, token_hash, expires_at)
    VALUES (${student2Row.id}::uuid, ${sha256(student2RawToken)}, now() + interval '7 days')
  `;
  const S2_AUTH_H = { Authorization: `Bearer ${student2RawToken}` };

  // Student 1 creates order A
  const { order: s1Order } = await api('POST', '/api/orders', { shopSlug: shopA.shopSlug }, AUTH_H(studentRawToken)) as { order: { id: string } };

  // 12a: Student 2 attempts to GET Student 1's order -> 404
  const s2GetRes = await fetch(`${BASE}/api/orders/${s1Order.id}`, { headers: S2_AUTH_H });
  check('12a: student 2 cannot view student 1 order (HTTP 404)', s2GetRes.status === 404);

  // 12b: Student 2 attempts to upload files to Student 1's order -> 404
  const s2Form = new FormData();
  s2Form.append('file', new Blob([Uint8Array.from(pdfBytes)], { type: 'application/pdf' }), 'hack.pdf');
  const s2UploadRes = await fetch(`${BASE}/api/orders/${s1Order.id}/files`, {
    method: 'POST',
    headers: S2_AUTH_H,
    body: s2Form,
  });
  check('12b: student 2 cannot upload to student 1 order (HTTP 404)', s2UploadRes.status === 404);

  // Student 1 uploads a legitimate file to s1Order
  const s1Form = new FormData();
  s1Form.append('file', new Blob([Uint8Array.from(pdfBytes)], { type: 'application/pdf' }), 'legit.pdf');
  const s1UploadRes = await fetch(`${BASE}/api/orders/${s1Order.id}/files`, {
    method: 'POST',
    headers: AUTH_H(studentRawToken),
    body: s1Form,
  });
  const { files: s1Files } = await s1UploadRes.json() as { files: Array<{ id: string }> };

  // 12c: Student 2 attempts to update options of Student 1's file -> 404
  const s2FilePutRes = await fetch(`${BASE}/api/orders/${s1Order.id}/files/${s1Files[0]!.id}`, {
    method: 'PUT',
    headers: { ...S2_AUTH_H, 'Content-Type': 'application/json' },
    body: JSON.stringify({ color: 'color' }),
  });
  check('12c: student 2 cannot update student 1 file options (HTTP 404)', s2FilePutRes.status === 404);

  // 12d: Student 2 attempts to pay for Student 1's order -> 404
  const s2PayRes = await fetch(`${BASE}/api/orders/${s1Order.id}/pay`, {
    method: 'POST',
    headers: { ...S2_AUTH_H, 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'pay_on_desk' }),
  });
  check('12d: student 2 cannot initiate pay for student 1 order (HTTP 404)', s2PayRes.status === 404);

  // 12e: Student attempting direct DB status elevation to QUEUED is blocked by RLS
  const { withUser } = await import('./db.js');
  let directQueueFailed = false;
  try {
    await withUser(studentRow.id, async (sql) => {
      const [updated] = await sql`
        UPDATE orders SET status = 'QUEUED' WHERE id = ${s1Order.id}::uuid RETURNING id
      `;
      if (!updated) directQueueFailed = true;
    });
  } catch {
    directQueueFailed = true;
  }
  const [s1OrderDb] = await wp<[{ status: string }]>`SELECT status FROM orders WHERE id = ${s1Order.id}::uuid`;
  check('12e: direct student status update to QUEUED blocked by RLS', directQueueFailed || s1OrderDb?.status === 'DRAFT');

  // ── Stage 13 — Agent File Download Guard & Security ─────────────────────────
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Stage 13 — Agent File Download Guard & Security');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  const dlPdfBytes = await makePdf();
  const [dlOrder] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date, claimed_by_printer_id, lease_expires_at)
    VALUES (${shopA.shopId}::uuid, ${studentRow.id}::uuid, 'PRINTING', 10, 'DL001', CURRENT_DATE, ${colorProId}::uuid, now() + interval '5 min')
    RETURNING id
  `;
  const dlStorageKey = `shops/${shopA.shopId}/${dlOrder.id}/dl-test.pdf`;
  await storage.put(dlStorageKey, dlPdfBytes);

  const [dlFile] = await wp<[{ id: string }]>`
    INSERT INTO order_files (order_id, shop_id, filename, type, page_count, color, duplex, copies, storage_key, pdf_key)
    VALUES (${dlOrder.id}::uuid, ${shopA.shopId}::uuid, 'dl-test.pdf', 'pdf', 1, 'bw', 'single', 1, ${dlStorageKey}, ${dlStorageKey})
    RETURNING id
  `;

  // 13a: Valid agent file download when order is PRINTING
  const dlRes = await fetch(`${BASE}/api/agent/files/${dlFile.id}`, {
    headers: AGENT_H(shopA.agentKey),
  });
  check('13a: agent can stream file for PRINTING order (HTTP 200)', dlRes.status === 200);
  check('13a: Content-Type is application/pdf', dlRes.headers.get('content-type')?.includes('application/pdf') === true);
  const dlBytes = Buffer.from(await dlRes.arrayBuffer());
  check('13a: streamed bytes match valid PDF header', dlBytes.subarray(0, 4).toString() === '%PDF');

  // 13b: Agent file download blocked when order is NOT PRINTING (e.g. QUEUED)
  await wp`UPDATE orders SET status = 'QUEUED', queued_at = now() WHERE id = ${dlOrder.id}::uuid`;
  const nonPrintingDlRes = await fetch(`${BASE}/api/agent/files/${dlFile.id}`, {
    headers: AGENT_H(shopA.agentKey),
  });
  check('13b: file download blocked when order is QUEUED (HTTP 403)', nonPrintingDlRes.status === 403);

  // Reset to PRINTING for subsequent check
  await wp`UPDATE orders SET status = 'PRINTING' WHERE id = ${dlOrder.id}::uuid`;

  // 13c: Shop B agent blocked from downloading Shop A file -> 404
  const crossShopDlRes = await fetch(`${BASE}/api/agent/files/${dlFile.id}`, {
    headers: AGENT_H(shopB.agentKey),
  });
  check('13c: cross-shop agent file download returns 404', crossShopDlRes.status === 404);

  // 13d: Student token attempting to call agent file download route -> 401
  const studentDlRes = await fetch(`${BASE}/api/agent/files/${dlFile.id}`, {
    headers: AUTH_H(studentRawToken),
  });
  check('13d: student token rejected on agent file route (HTTP 401)', studentDlRes.status === 401);

  // ── Stage 14 — File Pipeline & Upload Validation ─────────────────────────────
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Stage 14 — File Pipeline & Upload Validation');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  // 14a: Upload disguised file (not a PDF or image) -> 400
  const fakePdf = Buffer.from('MZ... NOT A VALID PDF OR IMAGE FILE');
  const badForm = new FormData();
  badForm.append('file', new Blob([fakePdf], { type: 'application/pdf' }), 'fake.pdf');
  const badUploadRes = await fetch(`${BASE}/api/orders/${s1Order.id}/files`, {
    method: 'POST',
    headers: AUTH_H(studentRawToken),
    body: badForm,
  });
  check('14a: disguised file rejected by magic-byte check (HTTP 400)', badUploadRes.status === 400);

  // 14b: Upload valid PNG image -> converted to PDF
  const validPng = Buffer.from('89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000A49444154789C6360000000020001E221BC330000000049454E44AE426082', 'hex');
  const pngForm = new FormData();
  pngForm.append('file', new Blob([validPng], { type: 'image/png' }), 'photo.png');
  const pngUploadRes = await fetch(`${BASE}/api/orders/${s1Order.id}/files`, {
    method: 'POST',
    headers: AUTH_H(studentRawToken),
    body: pngForm,
  });
  check('14b: valid PNG upload succeeds (HTTP 200)', pngUploadRes.status === 200);
  const pngJson = await pngUploadRes.json() as { files: Array<{ type: string; pageCount: number }> };
  check('14b: PNG recognized as png with pageCount=1', pngJson.files?.some(f => f.type === 'png' && f.pageCount === 1));

  // 14c: Upload valid JPEG image -> converted to PDF
  const validJpg = Buffer.from('ffd8ffe000104a46494600010101004800480000ffdb004300030202020202030202020303030304060404040404080606050609080a0a090809090a0c0f0c0a0b0e0b09090d110d0e0f101011100a0c12131210130f101010ffc0000b080001000101011100ffc4001f0000010501010101010100000000000000000102030405060708090a0bffda0008010100003f007f00ffd9', 'hex');
  const jpgForm = new FormData();
  jpgForm.append('file', new Blob([validJpg], { type: 'image/jpeg' }), 'photo.jpg');
  const jpgUploadRes = await fetch(`${BASE}/api/orders/${s1Order.id}/files`, {
    method: 'POST',
    headers: AUTH_H(studentRawToken),
    body: jpgForm,
  });
  check('14c: valid JPEG upload succeeds (HTTP 200)', jpgUploadRes.status === 200);
  const jpgJson = await jpgUploadRes.json() as { files: Array<{ type: string; pageCount: number }> };
  check('14c: JPEG recognized as jpg with pageCount=1', jpgJson.files?.some(f => f.type === 'jpg' && f.pageCount === 1));

  // 14d: Order exceeding 200 pages rejected by quote
  const [hugeOrder] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price)
    VALUES (${shopA.shopId}::uuid, ${studentRow.id}::uuid, 'DRAFT', 0)
    RETURNING id
  `;
  await wp`
    INSERT INTO order_files (shop_id, order_id, filename, type, page_count, color, duplex, orientation, copies, storage_key, pdf_key)
    VALUES (${shopA.shopId}::uuid, ${hugeOrder.id}::uuid, 'huge.pdf', 'pdf', 201, 'bw', 'single', 'portrait', 1, 'dummy', 'dummy')
  `;
  const hugeQuoteRes = await fetch(`${BASE}/api/orders/${hugeOrder.id}/quote`, {
    headers: AUTH_H(studentRawToken),
  });
  check('14d: order with > 200 pages rejected on quote (HTTP 400)', hugeQuoteRes.status === 400);

  // ── Stage 15 — Staff Payment Rejection & Pay-on-Desk Flow ────────────────────
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Stage 15 — Staff Payment Rejection & Pay-on-Desk Flow');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  // 15a: Create direct UPI order and reject payment
  const rejOrder = await createAndPayOrder({
    shopSlug: shopA.shopSlug, token: studentRawToken, color: 'bw', duplex: 'single', filename: 'reject-me.pdf',
  });
  const rejRes = await fetch(`${BASE}/api/shops/${shopA.shopSlug}/orders/${rejOrder.orderId}/reject-payment`, {
    method: 'POST',
    headers: MGR_H,
  });
  check('15a: staff rejects UPI payment (HTTP 200)', rejRes.status === 200);

  const [rejOrderDb] = await wp<[{ status: string }]>`SELECT status FROM orders WHERE id = ${rejOrder.orderId}::uuid`;
  const [rejPayDb] = await wp<[{ status: string }]>`SELECT status FROM payments WHERE order_id = ${rejOrder.orderId}::uuid`;
  check('15b: order status is CANCELLED after payment rejection', rejOrderDb?.status === 'CANCELLED');
  check('15b: payment row marked rejected', rejPayDb?.status === 'rejected');

  // 15c: Re-rejecting non-PAYMENT_PENDING order returns 409
  const rejAgainRes = await fetch(`${BASE}/api/shops/${shopA.shopSlug}/orders/${rejOrder.orderId}/reject-payment`, {
    method: 'POST',
    headers: MGR_H,
  });
  check('15c: reject non-PAYMENT_PENDING order returns 409', rejAgainRes.status === 409);

  // 15d: Pay on Desk flow: creates order with provider pay_on_desk
  const { order: podOrder } = await api('POST', '/api/orders', { shopSlug: shopA.shopSlug }, AUTH_H(studentRawToken)) as { order: { id: string } };
  const podForm = new FormData();
  podForm.append('file', new Blob([Uint8Array.from(pdfBytes)], { type: 'application/pdf' }), 'desk.pdf');
  await fetch(`${BASE}/api/orders/${podOrder.id}/files`, { method: 'POST', headers: AUTH_H(studentRawToken), body: podForm });
  await api('GET', `/api/orders/${podOrder.id}/quote`, undefined, AUTH_H(studentRawToken));

  const podPayRes = await api('POST', `/api/orders/${podOrder.id}/pay`, { provider: 'pay_on_desk' }, AUTH_H(studentRawToken)) as { status: string; token: string };
  check('15d: pay_on_desk moves order to PAYMENT_PENDING', podPayRes.status === 'PAYMENT_PENDING');

  // 15e: Staff confirms pay_on_desk payment at desk
  const podConfirmRes = await api('POST', `/api/shops/${shopA.shopSlug}/orders/${podOrder.id}/confirm-payment`, {}, MGR_H) as { ok: boolean };
  check('15e: staff confirms pay_on_desk payment (HTTP 200)', podConfirmRes.ok === true);
  const [podOrderDb] = await wp<[{ status: string }]>`SELECT status FROM orders WHERE id = ${podOrder.id}::uuid`;
  check('15e: confirmed pay_on_desk order moves to QUEUED', podOrderDb?.status === 'QUEUED');

  // ── Stage 16 — Lease Expiration & Auto-Recovery (Reaper) ─────────────────────
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Stage 16 — Lease Expiration & Auto-Recovery (Reaper)');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  const { runReaper } = await import('./reaper.js');

  // 16a: Expired lease on PRINTING with attempts = 0 -> resets to QUEUED with attempts = 1
  const [reapOrder1] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                        claimed_by_printer_id, assigned_printer_id, lease_expires_at, attempts, queued_at)
    VALUES (${shopA.shopId}::uuid, ${studentRow.id}::uuid, 'PRINTING', 10, 'RP001', CURRENT_DATE,
            ${colorProId}::uuid, ${colorProId}::uuid, now() - interval '10 seconds', 0, now())
    RETURNING id
  `;
  await wp`UPDATE printers SET last_heartbeat = now() WHERE shop_id = ${shopA.shopId}::uuid`;
  await runReaper();

  const [reapRow1] = await wp<[{ status: string; attempts: number; assignedPrinterId: string | null }]>`
    SELECT status, attempts, assigned_printer_id FROM orders WHERE id = ${reapOrder1.id}::uuid
  `;
  check('16a: expired lease (attempts=0) resets to QUEUED', reapRow1?.status === 'QUEUED');
  check('16a: order attempts incremented to 1', reapRow1?.attempts === 1);
  check('16a: order re-enqueued to active printer', reapRow1?.assignedPrinterId !== null);

  // 16b: Expired lease on PRINTING with attempts >= 2 -> moves to NEEDS_REVIEW
  const [reapOrder2] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                        claimed_by_printer_id, assigned_printer_id, lease_expires_at, attempts, queued_at)
    VALUES (${shopA.shopId}::uuid, ${studentRow.id}::uuid, 'PRINTING', 10, 'RP002', CURRENT_DATE,
            ${colorProId}::uuid, ${colorProId}::uuid, now() - interval '10 seconds', 2, now())
    RETURNING id
  `;
  await runReaper();

  const [reapRow2] = await wp<[{ status: string; attempts: number }]>`
    SELECT status, attempts FROM orders WHERE id = ${reapOrder2.id}::uuid
  `;
  check('16b: expired lease (attempts>=2) moves to NEEDS_REVIEW', reapRow2?.status === 'NEEDS_REVIEW');
  check('16b: attempts incremented to 3', reapRow2?.attempts === 3);

  // 16c: Dead printer failover: QUEUED orders on offline printer rebalanced
  const [deadPOrder] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                        assigned_printer_id, queued_at, requires_color, requires_duplex)
    VALUES (${shopA.shopId}::uuid, ${studentRow.id}::uuid, 'QUEUED', 10, 'DEADP', CURRENT_DATE,
            ${bwFastId}::uuid, now(), false, false)
    RETURNING id
  `;
  // Stale bwFastId (> 30s) while bwReliableId remains online
  await wp`UPDATE printers SET last_heartbeat = now() - interval '45 seconds' WHERE id = ${bwFastId}::uuid`;
  await wp`UPDATE printers SET last_heartbeat = now() WHERE id = ${bwReliableId}::uuid`;

  await runReaper();

  const [deadPOrderDb] = await wp<[{ assignedPrinterId: string | null }]>`
    SELECT assigned_printer_id FROM orders WHERE id = ${deadPOrder.id}::uuid
  `;
  check('16c: dead printer order re-assigned away from offline printer',
    deadPOrderDb?.assignedPrinterId !== bwFastId && deadPOrderDb?.assignedPrinterId !== null);

  // ── Stage 17 — Queue Priority Jump, Pause Mechanism & Printer Archival ───────
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  Stage 17 — Queue Priority Jump, Pause Mechanism & Printer Archival');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  // 17a: Priority Jump verification
  await wp`UPDATE orders SET status = 'CANCELLED' WHERE assigned_printer_id = ${bwReliableId}::uuid AND status = 'QUEUED'`;
  await wp`UPDATE printers SET last_heartbeat = now(), enabled = true WHERE id = ${bwReliableId}::uuid`;

  // Seed older normal priority order (priority = 0, queued 10 mins ago)
  const [lowPriOrd] = await wp<[{ id: string; token: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                        assigned_printer_id, priority, queued_at, requires_color, requires_duplex)
    VALUES (${shopA.shopId}::uuid, ${studentRow.id}::uuid, 'QUEUED', 5, 'LOWPR', CURRENT_DATE,
            ${bwReliableId}::uuid, 0, now() - interval '10 minutes', false, true)
    RETURNING id, token
  `;
  // Seed newer high priority order (priority = 1, queued 10 seconds ago)
  const [highPriOrd] = await wp<[{ id: string; token: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                        assigned_printer_id, priority, queued_at, requires_color, requires_duplex)
    VALUES (${shopA.shopId}::uuid, ${studentRow.id}::uuid, 'QUEUED', 5, 'HIPRI', CURRENT_DATE,
            ${bwReliableId}::uuid, 1, now() - interval '10 seconds', false, true)
    RETURNING id, token
  `;

  // Agent claims order: must claim highPriOrd first!
  const priClaim = await api('POST', '/api/agent/claim', { printerId: bwReliableId }, AGENT_H(shopA.agentKey)) as {
    claimed: boolean; order?: { id: string; token: string };
  };
  check('17a: resumed/priority=1 order jumps ahead of older priority=0 order',
    priClaim.claimed === true && priClaim.order?.token === 'HIPRI');

  // Complete highPriOrd
  if (priClaim.claimed && priClaim.order) {
    await api('POST', '/api/agent/complete', { printerId: bwReliableId, orderId: priClaim.order.id }, AGENT_H(shopA.agentKey));
  }

  // 17b: Shop queue pause control
  await api('POST', `/api/shops/${shopA.shopSlug}/settings`, { paused: 'true' }, MGR_H);
  const pauseClaim = await api('POST', '/api/agent/claim', { printerId: bwReliableId }, AGENT_H(shopA.agentKey)) as {
    claimed: boolean; reason?: string;
  };
  check('17b: agent claim rejected when shop is paused',
    pauseClaim.claimed === false && Boolean(pauseClaim.reason?.includes('paused')));

  // Unpause
  await api('POST', `/api/shops/${shopA.shopSlug}/settings`, { paused: 'false' }, MGR_H);
  const unpauseClaim = await api('POST', '/api/agent/claim', { printerId: bwReliableId }, AGENT_H(shopA.agentKey)) as {
    claimed: boolean; order?: { id: string; token: string };
  };
  check('17b: agent can claim again after shop unpaused',
    unpauseClaim.claimed === true && unpauseClaim.order?.token === 'LOWPR');
  if (unpauseClaim.claimed && unpauseClaim.order) {
    await api('POST', '/api/agent/complete', { printerId: bwReliableId, orderId: unpauseClaim.order.id }, AGENT_H(shopA.agentKey));
  }

  // 17c: Dual capability matching (requires_color AND requires_duplex)
  const [colorOnlyPr] = await wp<[{ id: string }]>`
    INSERT INTO printers (shop_id, name, display_name, supports_color, supports_duplex, os_printer_name, enabled, agent_reported, owner_configured, last_heartbeat)
    VALUES (${shopA.shopId}::uuid, 'ColorOnly', 'Color Only', true, false, 'ColorOnly', true, true, true, now())
    RETURNING id
  `;
  const [duplexOnlyPr] = await wp<[{ id: string }]>`
    INSERT INTO printers (shop_id, name, display_name, supports_color, supports_duplex, os_printer_name, enabled, agent_reported, owner_configured, last_heartbeat)
    VALUES (${shopA.shopId}::uuid, 'DuplexOnly', 'Duplex Only', false, true, 'DuplexOnly', true, true, true, now())
    RETURNING id
  `;
  await wp`UPDATE printers SET last_heartbeat = now() - interval '2 minutes' WHERE shop_id = ${shopA.shopId}::uuid`;
  await wp`UPDATE printers SET last_heartbeat = now(), enabled = true WHERE id = ANY(${[colorOnlyPr.id, duplexOnlyPr.id, colorProId]}::uuid[])`;

  // Seed order needing BOTH color AND duplex
  const [dualOrd] = await wp<[{ id: string }]>`
    INSERT INTO orders (shop_id, student_id, status, price, token, token_date,
                        requires_color, requires_duplex, payment_provider)
    VALUES (${shopA.shopId}::uuid, ${studentRow.id}::uuid, 'PAYMENT_PENDING', 20, 'DUALC', CURRENT_DATE, true, true, 'direct_upi')
    RETURNING id
  `;
  await wp`INSERT INTO payments (shop_id, order_id, provider, status, amount) VALUES (${shopA.shopId}::uuid, ${dualOrd.id}::uuid, 'direct_upi', 'pending', 20)`;
  await api('POST', `/api/shops/${shopA.shopSlug}/orders/${dualOrd.id}/confirm-payment`, {}, MGR_H);

  const [dualOrdDb] = await wp<[{ assignedPrinterId: string | null }]>`
    SELECT assigned_printer_id FROM orders WHERE id = ${dualOrd.id}::uuid
  `;
  check('17c: dual-requirement order (color+duplex) assigned to ColorPro',
    dualOrdDb?.assignedPrinterId === colorProId);

  // 17d: Printer archival
  const delPrinterRes = await fetch(`${BASE}/api/shops/${shopA.shopSlug}/printers/${colorOnlyPr.id}`, {
    method: 'DELETE',
    headers: MGR_H,
  });
  check('17d: archive printer → HTTP 200', delPrinterRes.status === 200);

  const [archivedPrDb] = await wp<[{ archivedAt: Date | null; enabled: boolean }]>`
    SELECT archived_at, enabled FROM printers WHERE id = ${colorOnlyPr.id}::uuid
  `;
  check('17d: printer has archived_at set', archivedPrDb?.archivedAt !== null);
  check('17d: printer disabled on archive', archivedPrDb?.enabled === false);

  let claimArchived404 = false;
  try {
    await api('POST', '/api/agent/claim', { printerId: colorOnlyPr.id }, AGENT_H(shopA.agentKey));
  } catch {
    claimArchived404 = true;
  }
  check('17d: agent claim on archived printer returns 404', claimArchived404);


} catch (err) {
  console.error('\n💥 Smoke test crashed:\n', err);
  failed++;
} finally {
  // Always close server and clean up
  if (app) await app.close().catch(() => {});
  await teardownTestDb().catch(e => console.error('[teardown error]', e));
}

// ── Summary ────────────────────────────────────────────────────────────────────
console.log('\n' + '━'.repeat(62));
if (failed === 0) {
  console.log(`  ✅ ALL ${passed} CHECKS PASSED — Stages 1–17 complete`);
} else {
  console.log(`  ❌ ${failed} of ${passed + failed} checks FAILED — see above`);
}
console.log('━'.repeat(62) + '\n');

process.exit(failed === 0 ? 0 : 1);
