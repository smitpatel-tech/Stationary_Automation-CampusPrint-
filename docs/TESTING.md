# Testing

## Automated Tests

### Backend Smoke Test

**Command**: `cd backend && npm run smoke`

**Script**: [`backend/src/smoke.ts`](../backend/src/smoke.ts)

**Prerequisites**:
```bash
# Start Postgres 16 (first time only; or already running)
cd backend
docker compose up -d
# Wait ~5 seconds for PG to be ready, then:
npm run smoke
```

**What it does**:
1. Connects as `PG_SUPERUSER_URL` (default: `postgres://postgres:postgres@localhost:5432/postgres`).
2. Creates a fresh ephemeral database (`campusprint_smoke_<timestamp>`).
3. Runs all migrations from `backend/migration/` via the migration runner.
4. Seeds test data (two shops A and B, test students, printers) using `workerPool` directly.
5. Starts the Fastify app against the ephemeral DB.
6. Runs HTTP checks: order flow, agent claim/complete, printer routing, cross-tenant isolation.
7. Drops the ephemeral database on completion (pass or fail).

**Expected output**: `✅ ALL CHECKS PASSED`

**When to run**: After **any backend change** — routes, middleware, schema, pricing, or agent logic.

> [!IMPORTANT]
> If the smoke test fails, do not proceed to the next stage. Fix the failure first.

### Smoke Test Coverage

| Stage | Domain | Checks |
|---|---|---|
| **Stage 1** | Auth, Routing, Heartbeat | DRAFT → pay → QUEUED → PRINTING → READY; printer routing (color/duplex); double-complete 409; cross-tenant agent 404; test print job lifecycle |
| **Stage 2** | Tenancy & Roles | `shopGuard` role access (staff vs owner-only, 404 for non-members); `/api/auth/me`; staff invites; agent pairing code & auto-revocation; logout; superadmin access |
| **Stage 3** | Queue Engine | 3/3/3 load balance across 3 identical printers; color capability routing; no eligible printer fallback (NULL); hold/resume with priority boost; agent fail & auto-disable; concurrent claim mutex |
| **Stage 4** | Payments & Tabs | Manager payments query (pending, paid, cancelled); payments cross-tenant 404; cancel AWAITING_PAYMENT; cancel PRINTING 409 |
| **Stage 5** | Queue & Printers | Queue active/history shapes; printerId filter; printer enable guard (`os_printer_name` required); printer drain; collect READY order (200); collect non-READY (409) |
| **Stage 8** | Production Sweeps | 8A File retention sweep (24h TTL, disk deletion, idempotency); 8B Order expiry sweep (stale DRAFT & AWAITING_PAYMENT); 8C NEEDS_REVIEW re-enqueue & cancel with refund status |
| **Stage 9** | Tiered Pricing | Dynamic rules CRUD; public shop info rules; price calculation across tiers and fallbacks |
| **Stage 10** | Student Profile | Profile completion; phone number validation & persistence |
| **Stage 11** | Device Limits | Superadmin shop device limits; FIFO session eviction |
| **Stage 12** | Student-to-Student Isolation | Cross-student order viewing (404), upload (404), file edit (404), payment (404); direct status elevation to QUEUED blocked by PostgreSQL RLS |
| **Stage 13** | Agent File Download Guard | Streaming PDF in PRINTING status (200); non-PRINTING orders blocked (403); cross-shop download blocked (404); student tokens blocked (401) |
| **Stage 14** | File Pipeline & Uploads | Disguised non-PDF files rejected by magic-byte check (400); valid PNG & JPEG auto-converted to A4 PDF with page count = 1; max pages limit (>200) rejected on quote (400) |
| **Stage 15** | Staff Rejection & Pay-on-Desk | Staff rejects UPI payment (order CANCELLED, payment rejected); reject non-PAYMENT_PENDING (409); Pay-on-Desk flow (DRAFT → PAYMENT_PENDING → counter confirmation → QUEUED) |
| **Stage 16** | Lease Expiration (Reaper) | Expired lease with attempts=0 reset to QUEUED and rebalanced; expired lease with attempts>=2 moved to NEEDS_REVIEW; dead printer failover |
| **Stage 17** | Queue Priority & Controls | Resumed/boosted order (priority=1) jumps ahead in agent claim; shop pause setting blocks agent claims; dual capability matching (color+duplex); printer archival |

### TypeScript Compilation Check

```bash
cd backend && npx tsc --noEmit
```

Expected: zero errors. Run this before any pull request or deploy.

---

## No Automated Frontend Tests

There is currently **no automated test suite** for the React frontend. Planned for Stage 7.

---

## No Postgres / Docker on This Machine?

The smoke test requires a running Postgres instance. Use Docker:

```bash
cd backend
docker compose up -d          # starts Postgres 16 on port 5432
# wait 5 s for PG to be ready
npm run smoke
```

The `docker-compose.yml` in `backend/` starts Postgres 16 with:
- User: `postgres` / Password: `postgres`
- Port: 5432
- Mounts `migration/001_init.sql` for reference (the smoke test runs it programmatically)

Alternatively, point `PG_SUPERUSER_URL` at any Postgres 15+ superuser connection.

---

## Acceptance Criteria

| # | Criterion | How to verify |
|---|-----------|---------------|
| 1 | Smoke test passes | `cd backend && npm run smoke` |
| 2 | TypeScript compiles clean | `cd backend && npx tsc --noEmit` |
| 3 | DRAFT → QUEUED (via payment) | Smoke test |
| 4 | QUEUED → PRINTING → READY via agent claim/complete | Smoke test |
| 5 | Color order only claimed by color printer | Smoke test |
| 6 | Duplex order only claimed by duplex printer | Smoke test |
| 7 | `POST /api/agent/complete` returns 409 if order not PRINTING | Smoke test |
| 8 | Cross-tenant: Shop A creds → 404 on Shop B data | Smoke test |
| 9 | Razorpay webhook HMAC validation | Smoke test |
| 10 | Concurrent claims: only one succeeds | Smoke test |
| 11 | Staff confirm UPI payment → QUEUED | Manual test |
| 12 | Web Push fires on READY | Manual (requires push-capable browser) |
| 13 | `POST /api/dev/student` endpoint does not exist | Verify endpoint list |

---

## Remaining Untested Scenarios

| Scenario | Risk | Notes |
|----------|------|-------|
| Frontend component rendering | Medium | No React test suite |
| Gateway payment link creation & webhooks | Medium | Excluded per local test mode (requires gateway test keys) |
| Agent Electron native OS printing | Medium | Manual Windows desktop verification |
| Web Push notification delivery | Low | External FCM/browser push dependency |
| Session expiry (7-day TTL) | Low | Manual / simulated time only |

---

## Test Commands

| Command | What it tests |
|---------|---------------|
| `cd backend && npm run smoke` | Backend API end-to-end, cross-tenant isolation, routing |
| `cd backend && npx tsc --noEmit` | TypeScript compilation |
| `cd frontend && npm run build` | Frontend TypeScript + Vite bundle |

---

## Planned Tests (Future Stages)

**Stage 3:**
- 9 orders over 3 identical B&W printers distribute 3/3/3.
- Color and duplex capability routing.
- No eligible printer → order unassigned until one comes online.
- Hold/resume priority: resumed order jumps ahead on its printer.
- Cancel on PRINTING returns 409.
- 31 pending orders are all returned on page 1 of queue.
- Lease expiry: expired PRINTING returns to QUEUED, then NEEDS_REVIEW after 2 attempts.

**Stage 4:**
- Webhook: valid signature accepted, invalid rejected, duplicate is no-op.
- A valid event from shop A cannot confirm shop B's payment.
- Student context cannot set order to QUEUED.

**Stage 7:**
- Playwright e2e: automate the full student + manager flow.
