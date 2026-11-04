# Payments

## Payment Providers

Three providers are implemented. A fourth (`pay_on_desk`) sends the order to PAYMENT_PENDING with manager confirmation required.

| Provider value | Trigger | Confirmation mechanism | Resulting status |
|----------------|---------|------------------------|-----------------|
| `gateway` | Student clicks "Pay Online" with Razorpay configured | Server-side: Razorpay API polling OR webhook | QUEUED (or CANCELLED on expiry) |
| `direct_upi` | Student clicks "I've Paid" after UPI QR scan | Manual: manager clicks Confirm Payment | QUEUED (or CANCELLED on reject) |
| `pay_on_desk` | Student clicks "Pay at Desk" | Manual: manager clicks Confirm Payment | QUEUED (or CANCELLED on reject) |

> [!IMPORTANT]
> **Business invariant**: A print job must never be authorized solely because the client reported a successful payment. Payment must be confirmed by one of the server-side mechanisms above.

> [!IMPORTANT]
> The `mock` payment provider has been **removed**. If a shop has no Razorpay keys configured and `provider='gateway'` is requested, the backend returns HTTP 400. There is no automatic fallback to a mock/instant-pay path.

## Per-shop Razorpay Configuration

Razorpay credentials are stored **per-shop** in the `shop_payment_secrets` table, encrypted with AES-256-GCM using `SECRETS_MASTER_KEY`. They are never returned to the browser (only the last 4 characters of the key ID are shown in Settings).

**Loading**: `loadShopSecrets(sql, shopId)` in [`gateway.ts`](../backend/src/gateway.ts) fetches and decrypts the shop's credentials inside a `withShop()` transaction. Returns `null` if not configured.

**Setting**: `POST /api/shops/:slug/settings/payment-secrets` (owner only) accepts `{ keyId, keySecret, webhookSecret }` and stores them encrypted.

## Direct UPI Provider

**Implemented in**: [`ordersRoutes.ts`](../backend/src/routes/ordersRoutes.ts) and [`managerRoutes.ts`](../backend/src/routes/managerRoutes.ts)

### Flow

1. Student chooses "Pay via UPI" → frontend shows QR code generated from the shop's UPI ID via `api.qrserver.com`.
2. Student scans/pays in their UPI app, then clicks "I've Paid".
3. Frontend calls `POST /api/orders/:id/pay {provider:"direct_upi"}`.
4. Backend sets order to `PAYMENT_PENDING` and creates a `payments` row with `status='pending'`.
5. Manager sees the order in the **Pending** tab of the Payments screen.
6. Manager clicks **Confirm Payment** → `POST /api/shops/:slug/orders/:token/confirm-payment`:
   - Order → `QUEUED`
   - Payment → `status='paid'`, `confirmed_by=<userId>`, `confirmed_at=now`
7. Alternatively, manager clicks **Reject** → order → `CANCELLED`, payment → `status='rejected'`.

### Limitations

- No UTR (transaction reference) is captured or validated — there is no UTR input field in the current frontend or backend code. `payments.utr` column exists but is never set.
- The QR code is rendered by an external service (`api.qrserver.com`) using the UPI deep link — it is not generated locally.

## Razorpay Gateway Provider

**Implemented in**: [`gateway.ts`](../backend/src/gateway.ts), [`ordersRoutes.ts`](../backend/src/routes/ordersRoutes.ts), [`webhookRoutes.ts`](../backend/src/routes/webhookRoutes.ts)

### Configuration

Per-shop credentials are stored encrypted in `shop_payment_secrets`. Set via the owner dashboard:
**Settings → Payment → Razorpay credentials** (`POST /api/shops/:slug/settings/payment-secrets`).

Also set `enable_gateway=true` via Settings → Payment Provider.

### Flow

1. Student clicks "Pay Online" → `POST /api/orders/:id/pay {provider:"gateway"}`.
2. Backend calls `createPaymentLink(secrets, ...)` → Razorpay REST API (`POST /v1/payment_links`).
   - Uses HTTP Basic Auth (`key_id:key_secret`).
   - Sets `callback_url` to `FRONTEND_URL/status/:orderId`.
3. Backend stores `gateway_payment_link_id` and `gateway_url` in `payments`.
4. Order → `AWAITING_PAYMENT`.
5. Frontend receives `gatewayUrl` and opens it in a new tab.
6. Student completes payment on Razorpay page; browser redirects back to `/status/:orderId`.

### Server-side Verification

Two mechanisms run in parallel:

**A. Polling** (always active for gateway orders):
- `GET /api/orders/:id` triggers `fetchLinkStatus(secrets, gateway_payment_link_id)` via Razorpay API.
- Rate-limited: only runs if `last_gateway_check_at < now - 5000 ms`.
- `last_gateway_check_at` is written **before** the API call to prevent thundering herd from concurrent polls.
- If status = `'paid'`: order → QUEUED, payment → `status='paid'`.
- If status = `'expired'` or `'cancelled'`: order → CANCELLED.
- Transient Razorpay errors are swallowed — the order stays AWAITING_PAYMENT.

**B. Webhook** (optional; requires `webhookSecret` set in shop credentials and a public URL):
- Configure in Razorpay Dashboard: event `payment_link.paid`, URL `https://<tunnel>/api/webhooks/razorpay/:shopId`.
- Backend verifies HMAC-SHA256 signature using `crypto.timingSafeEqual` before processing.
- Finds payment by `gateway_payment_link_id WHERE status != 'paid'` → idempotent duplicate protection.
- Order → QUEUED immediately (no polling delay).

### Void on Cancel

When a manager cancels an `AWAITING_PAYMENT` order with `provider='gateway'`:
- `voidPaymentLink(secrets, linkId)` is called fire-and-forget via `.catch()`.
- Calls `POST https://api.razorpay.com/v1/payment_links/{linkId}/cancel`.
- Errors do not block the cancel operation.
- Already-cancelled or paid links are handled gracefully (400 responses are treated as success).

**Implemented in**: cancel route in [`managerRoutes.ts`](../backend/src/routes/managerRoutes.ts) via `voidPaymentLink()` in [`gateway.ts`](../backend/src/gateway.ts).

## Webhook Route

```
POST /api/webhooks/razorpay/:shopId
```

- `:shopId` (UUID) identifies the shop — taken from the URL, never from the request body.
- Validates HMAC-SHA256 signature using the shop's `webhookSecret`. Returns 401 if not configured or signature invalid.
- Handles event `payment.link.paid` only; all other events return 200 (ignored).
- Idempotent: duplicate events for an already-paid link are silently ignored.

## Payments List Endpoint

**Implemented in**: [`managerRoutes.ts`](../backend/src/routes/managerRoutes.ts)

```
GET /api/shops/:slug/payments?tab=pending|paid|cancelled&page=1&pageSize=50
```

Requires `staff` membership (or higher) in the shop.

**Response shape:**
```json
{
  "tab":       "pending",
  "counts":    { "pending": 3, "paid": 47, "cancelled": 2 },
  "page":      1,
  "pageSize":  50,
  "rows":      [ ... ]
}
```

**Tab behaviour:**

| Tab | Content | Pagination |
|-----|---------|-----------|
| `pending` | Orders with `status='PAYMENT_PENDING'` (any provider) | **Never paginated** — ALL rows returned always |
| `paid` | Orders with an associated `payments.status='paid'` | Newest-first, paginated |
| `cancelled` | Orders with `status='CANCELLED'` that had a payment provider | Newest-first, paginated |

Counts for all three tabs are always returned in every response, regardless of which tab is active.

## Duplicate Event Handling

- **Webhook**: uses `WHERE gateway_payment_link_id = ? AND status != 'paid'` — a second event for the same link finds no rows and is silently ignored.
- **Polling**: uses `UPDATE orders SET status = 'QUEUED' WHERE id = ? AND status = 'AWAITING_PAYMENT'` — idempotent; if already QUEUED, no rows are updated.
- **Claim**: atomic UPDATE with lease check — only one worker can claim an order (see [ORDER_LIFECYCLE.md](ORDER_LIFECYCLE.md)).

## Payment States

| `payments.status` | Meaning |
|-------------------|---------| 
| `pending` | Payment initiated; not yet confirmed |
| `paid` | Confirmed (by Razorpay, webhook, or manager) |
| `rejected` | Manager rejected a UPI payment |

## Refunds

> [!NOTE]
> **Not implemented.** There is no refund flow in the codebase. Refunds would need to be handled manually through the Razorpay dashboard for gateway payments.

## Pay on Desk

- `provider='pay_on_desk'` sets order to `PAYMENT_PENDING` (same as direct_upi).
- Manager confirms at the counter → `QUEUED`.
- No real payment processing — the shop collects cash/card physically.
