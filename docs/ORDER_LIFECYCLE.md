# Order Lifecycle

## Status State Machine

```
DRAFT
  │  POST /api/orders/:id/files (upload)
  │  PUT  /api/orders/:id/files/:fid (set options)
  │  GET  /api/orders/:id/quote
  │
  ├─── POST /api/orders/:id/pay {provider:"gateway"} ──▶ AWAITING_PAYMENT
  │         │   (Razorpay Payment Link created)
  │         │   Auto-checked every 5s on GET /api/orders/:id
  │         ├── Razorpay reports "paid" ─────────────────────────────────────▶ QUEUED
  │         └── Razorpay reports "expired" / "cancelled" ─────────────────▶ CANCELLED
  │
  ├─── POST /api/orders/:id/pay {provider:"direct_upi"} ──▶ PAYMENT_PENDING
  │         │   (Manager sees in dashboard pending section)
  │         ├── POST /api/shops/:slug/orders/:id/confirm-payment ──────────▶ QUEUED
  │         └── POST /api/shops/:slug/orders/:id/reject-payment ───────────▶ CANCELLED
  │
  └─── POST /api/orders/:id/pay {provider:"pay_on_desk"} ─────────────────▶ PAYMENT_PENDING
            (same confirm/reject flow as direct_upi)

QUEUED
  │   Agent polls POST /api/agent/claim every 2s
  │   Assigned printer selected by enqueueOrder() (Stage 3: fewest active jobs, capability match)
  │   Atomic claim: claim_next_order() — FOR UPDATE SKIP LOCKED in PL/pgSQL
  │
  ├─ claim succeeds ──────────────────────────────────────────────────────▶ PRINTING
  │         │   (5-minute lease; lease_expires_at set; claimed_by_printer_id set)
  │         │   Agent: download files via GET /api/agent/files/:fileId
  │         │   Agent: merge PDFs, send to OS spooler (always — no dry run)
  │         │
  │         ├── POST /api/agent/complete ──────────────────────────────▶ READY
  │         │         (push notification sent to student)
  │         │
  │         └── POST /api/agent/fail ─────────────────────────────────▶ NEEDS_REVIEW
  │
  └─ ON_HOLD (manager puts on hold; only from QUEUED)
        └── resume → QUEUED (priority=1, jumps to front of printer queue)

PRINTING
  │   (lease expires after 5 min)
  └── reap_expired_leases() → QUEUED (if attempts < 2) or NEEDS_REVIEW (if attempts ≥ 2)

READY
  │   Student collects prints
  └── POST /api/shops/:slug/orders/:id/collect ──────────────────────────▶ COLLECTED
            (writes order_events: status:COLLECTED, actorType=staff)

NEEDS_REVIEW
  │   Manager reviews in dashboard; manual action required
  ├── POST /api/shops/:slug/orders/:id/reenqueue ──────────────────────▶ QUEUED (Stage 3+)
  └── POST /api/shops/:slug/orders/:id/cancel ────────────────────────▶ CANCELLED
            (sets refund_status='required' if payment was gateway or UPI)

CANCELLED  ← terminal (refund_status='required' if gateway/UPI was paid)
COLLECTED  ← terminal
FAILED     ← (defined in schema; no code path sets this — Needs verification)
EXPIRED    ← set by reaper.ts expiry sweep: DRAFT orders >24 h, AWAITING_PAYMENT orders >30 min
```

## Status Definitions

| Status | Meaning |
|--------|---------|
| `DRAFT` | Order created; files may still be uploading / options being set |
| `AWAITING_PAYMENT` | Razorpay Payment Link created; waiting for payment |
| `PAYMENT_PENDING` | Student clicked "I've Paid" (UPI) or "Pay at Desk"; awaiting manager confirmation |
| `QUEUED` | Payment verified; token assigned; eligible for agent to claim |
| `ON_HOLD` | Manager has paused this specific order (from QUEUED only); PRINTING is never interrupted |
| `PRINTING` | Agent has claimed the order and is printing (5-min lease) |
| `READY` | Agent reported success; student can collect |
| `COLLECTED` | Staff marked as collected |
| `NEEDS_REVIEW` | Agent reported a print failure; manager must intervene |
| `FAILED` | Reserved; no code path transitions to this status |
| `CANCELLED` | Payment rejected, Razorpay link expired/cancelled, or cancelled by staff |
| `EXPIRED` | Order was abandoned: DRAFT >24 h or AWAITING_PAYMENT >30 min; set by expiry sweep in `reaper.ts` |

## Key Invariants

> [!IMPORTANT]
> These rules must be preserved when modifying order or payment code:

1. **Never set QUEUED based on a client-reported success.** The transition to QUEUED must come from: Razorpay API polling, a verified webhook (HMAC mandatory), or a staff action. This is also enforced at the DB level — `student_orders_update` RLS policy's `WITH CHECK` disallows QUEUED from student context.
2. **The PRINTING → READY transition** happens only via `POST /api/agent/complete`, authenticated with `agentGuard`. It checks `WHERE claimed_by_printer_id = ? AND status = 'PRINTING'` — double-reporting is rejected with HTTP 409.
3. **5-minute lease**: if the agent crashes mid-print, `reap_expired_leases()` (worker pool, every 10 s) resets the order to QUEUED (`attempts < 2`) or NEEDS_REVIEW (`attempts ≥ 2`).
4. **Claim is atomic**: `claim_next_order()` uses `FOR UPDATE SKIP LOCKED` — only one worker claims an order even if two workers poll simultaneously.
5. **PRINTING is never interrupted**: hold and cancel operations only work on QUEUED and ON_HOLD. Cancelling a PRINTING order returns HTTP 409.
6. **Token required before QUEUED**: the DB CHECK `status NOT IN ('QUEUED','ON_HOLD','PRINTING','READY','COLLECTED') OR token IS NOT NULL` enforces this. Tokens are assigned at pay time, scoped to `(shop_id, token_date)`.

## Cancellation Rules

| Status | Can cancel? | Notes |
|--------|------------|-------|
| DRAFT | ✅ | No payment to refund |
| AWAITING_PAYMENT | ✅ | Void open Razorpay link |
| PAYMENT_PENDING | ✅ | Manager reject-payment |
| QUEUED | ✅ | Sets `refund_status='required'` if gateway/UPI was paid |
| ON_HOLD | ✅ | Same as QUEUED |
| PRINTING | ❌ | 409 — do not interrupt |
| READY / COLLECTED | ❌ | 409 — already complete |
| NEEDS_REVIEW | ❌ (needs verification) | |
| CANCELLED / FAILED / EXPIRED | ❌ | Already terminal |

## Queue Engine (Stage 3 — Implemented)

`enqueueOrder(sql, orderId, opts)` in `backend/src/queue.ts` is the single entry point for ALL transitions into QUEUED:
- Selects the eligible printer (`enabled`, `archived_at IS NULL`, heartbeat within 30 s, capability match) with fewest `QUEUED+PRINTING` orders (ties broken by oldest `last_assigned_at`).
- Sets `assigned_printer_id`, `queued_at`, `priority` (1 if `boost=true`, else 0).
- No eligible printer → QUEUED with `assigned_printer_id = NULL` (reaper re-balances every 10 s).
- Writes an `order_events` row with `event='status:QUEUED'`.

Called by: `ordersRoutes` (Razorpay polling), `managerRoutes` (confirm-payment, resume, reenqueue), `webhookRoutes` (payment.link.paid), `agentRoutes` (fail re-enqueue), reaper.

## File Options Lock

Order files can only be modified when the order is in `DRAFT` or `AWAITING_PAYMENT` status. DB RLS `student_files_write` policy enforces this.

## Token Assignment

A short token (e.g. `2381A`) is assigned at pay time — not at order creation. The token:
- Is unique among today's non-cancelled orders for the shop (`uq_orders_token` partial index).
- Resets each calendar day (`token_date` is the shop-local date).
- Is displayed to the student on the Status screen.
- Is printed on the separator page so staff know which prints belong to which order.

Source: [`tokens.ts`](../backend/src/tokens.ts)

## Queue Position

`GET /api/orders/:id` returns `queuePosition` (1-based count of QUEUED orders with an older `queued_at`). This is an approximation — it counts all QUEUED orders for the shop, not only those the assigned printer can handle.

## Failure Handling

When `POST /api/agent/fail` is received:
1. Order status → `NEEDS_REVIEW`.
2. Printer is disabled (`enabled = false`, `last_error` set).
3. If `attempts < 2`: order is re-enqueued via `enqueueOrder()` on a different printer.
4. If `attempts ≥ 2`: order stays `NEEDS_REVIEW`; manager must intervene.
5. The rest of that printer's QUEUED orders are rebalanced to other printers.

> [!NOTE]
> Steps 2–5 are implemented in Stage 3 (`agentRoutes.ts` `/api/agent/fail` handler + `rebalancePrinter()` in `queue.ts`).

## Audit Trail

Every status change writes an `order_events` row with:
- `actor_type`: `student` / `staff` / `agent` / `system` / `gateway`
- `actor_id`: UUID of the user or agent (where applicable)
- `event`: e.g. `status:QUEUED`, `hold`, `resume`, `cancel`
- `detail`: JSONB with additional context

> [!NOTE]
> `order_events` writes are implemented in Stage 3. The table and schema exist; INSERT calls are now in all route handlers.
