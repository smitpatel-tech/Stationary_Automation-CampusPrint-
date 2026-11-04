# WhatsApp Integration

## Current Status: Not Implemented

WhatsApp integration **does not exist** in the current codebase.

No WhatsApp-related code, packages, or environment variables are present in:
- `backend/package.json`
- `backend/src/`
- `frontend/src/`
- `agent/src/`

## What Notifications Are Implemented

The only push notification mechanism is **Web Push** (VAPID-based):
- Triggered when an order moves to `READY` status (agent calls `POST /api/agent/complete`).
- See [`backend/src/push.ts`](../backend/src/push.ts) and [`docs/ARCHITECTURE.md`](ARCHITECTURE.md).

## Planned (Not Implemented)

PLAN.md and README.md do not describe a WhatsApp integration. Any WhatsApp notification feature would need to be designed and built from scratch.

Possible future approaches:
- **Twilio WhatsApp API** — send messages from a Twilio number.
- **WhatsApp Business API (Meta)** — official API, requires business account approval.
- **Baileys / unofficial** — not recommended for production.

If WhatsApp is added, update this document and add the relevant environment variables to [`SECURITY.md`](SECURITY.md) and `backend/.env.example`.
