# Project Overview

## Problem Statement

Campus stationery shops handle a chaotic mix of USB drives, WhatsApp forwards, and walk-in orders. Students queue physically, shop owners lose track of jobs, and there's no audit trail. CampusPrint replaces this with a mobile-first webapp where students upload documents themselves, get a price quote, pay, and collect prints using a 5-character token displayed on their phone.

## Users

| User | Role | Primary Interface |
|------|------|-------------------|
| **Student** | Uploads files, pays, collects | React PWA on mobile (localhost:5173) |
| **Shop owner / manager** | Confirms UPI payments, monitors queue, manages printers | `/manager` route in the same React app |
| **Shop PC** | Runs the Electron agent | Windows desktop — agent polls backend and prints |
| **Super-admin** | Creates shops, manages platform | `/admin` route (SUPER_ADMIN_EMAILS gated) |

## Goals

1. Students can order prints without visiting the counter first.
2. Payment is verified before printing begins.
3. The shop owner can monitor, confirm, and manage the queue from any device.
4. The Electron agent on the shop PC handles printing without requiring inbound internet access.
5. The system is production-ready — multi-tenant, RLS-enforced, no demo shortcuts.

## Scope (Current Implementation — Stages 1–8)

- **Multi-tenant** — unlimited shops, each fully isolated by PostgreSQL RLS.
- **No WhatsApp integration** — not implemented (see [WHATSAPP.md](WHATSAPP.md)).
- **No SMS/email** — notifications are Web Push only.
- **Production-ready** — Google OAuth, SHA-256 session hashes, AES-256-GCM payment secrets, HMAC webhook verification, no demo PINs or mock providers.

## Implementation Status

| Feature | Status | Notes |
|---------|--------|-------|
| Google Sign-In (student auth) | ✅ Implemented | `google-auth-library`, 7-day sessions |
| Student profile setup | ✅ Implemented | Name + phone, one-time |
| File upload (PDF/JPG/PNG) | ✅ Implemented | Magic-byte check, 20 MB limit, 50 files/request |
| Image → PDF conversion | ✅ Implemented | `pdf-lib`, A4, orientation-aware |
| Per-file options (color/duplex/copies) | ✅ Implemented | DRAFT and AWAITING_PAYMENT states only |
| Price quote | ✅ Implemented | Rates from `settings` table, live-configurable |
| Direct UPI payment | ✅ Implemented | QR code + "I've paid" → PAYMENT_PENDING → manager confirms |
| Razorpay gateway payment | ✅ Implemented | Payment Links, server-side polling + optional webhook |
| Pay on Desk | ✅ Implemented | Queues immediately; payment collected physically |
| Manager dashboard | ✅ Implemented | React, `/manager/:slug`, Google session auth |
| Manager: queue view | ✅ Implemented | Active + history, NEEDS_REVIEW badge, Re-enqueue button |
| Manager: confirm/reject UPI | ✅ Implemented | PAYMENT_PENDING → QUEUED or CANCELLED |
| Manager: printer management | ✅ Implemented | CRUD, drain, test page |
| Manager: settings | ✅ Implemented | Prices, payment provider switches, shop UPI ID |
| Manager: stats | ✅ Implemented | Today's totals by payment method and printer |
| Super-admin portal | ✅ Implemented | `/admin` — list, create, suspend, activate shops |
| Electron agent | ✅ Implemented | Windows, system tray, auto-launch |
| Agent: pairing UI | ✅ Implemented | 8-char code + agent name; key in `safeStorage` |
| Agent: OS printer detection | ✅ Implemented | PowerShell on Windows, `lpstat` on macOS/Linux |
| Agent: claim/print/complete loop | ✅ Implemented | 2s poll, 5-min atomic lease |
| Real OS printing (Windows) | ✅ Implemented | Electron `webContents.print()` |
| Real OS printing (macOS/Linux) | ✅ Implemented | `lp` (CUPS) |
| Separator page | ✅ Implemented | Token + student name on A4 |
| Web Push notifications | ✅ Implemented | VAPID, fire-and-forget on READY |
| PWA (installable, share target) | ✅ Implemented | `manifest.json`, `sw.js` |
| Cloudflare tunnel support | ✅ Implemented | `cloudflared.exe` bundled |
| Razorpay webhook | ✅ Implemented | HMAC mandatory; 401 if no secret |
| File retention / auto-delete | ✅ Implemented | `retention.ts` — purges files 24 h after terminal status |
| EXPIRED status transition | ✅ Implemented | `reaper.ts` — DRAFT (>24 h) and AWAITING_PAYMENT (>30 min) |
| COLLECTED status transition | ✅ Implemented | `POST /api/shops/:slug/orders/:id/collect` |
| NEEDS_REVIEW re-enqueue | ✅ Implemented | `POST /api/shops/:slug/orders/:id/reenqueue` |
| NEEDS_REVIEW cancel | ✅ Implemented | Cancel allowed from NEEDS_REVIEW; sets `refund_status=required` |
| Multi-tenant / multiple shops | ✅ Implemented | PostgreSQL RLS; unlimited shops |
| WhatsApp notifications | ❌ Not implemented | Not in codebase |
| Refunds | ❌ Not implemented | `refund_status` column exists; no Razorpay refund API call |
| Rate limiting (per-IP) | ❌ Not implemented | `@fastify/rate-limit` not installed |
| 3 orders per device per hour | ❌ Not implemented | Not enforced in code |

> [!IMPORTANT]
> Items marked ❌ are **planned or aspirational** but do not exist in the current codebase. Do not assume they are implemented.
