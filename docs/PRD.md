# CampusPrint — Product Requirements Document (PRD)

| Metadata | Details |
|---|---|
| **Product Name** | CampusPrint |
| **Document Version** | 1.0.0 (Production Architecture) |
| **Status** | Approved / Living Document |
| **Target Audience** | Engineering, Product, UI/UX, Operations |
| **Last Updated** | October 2026 |

---

## 1. Executive Summary & Vision

### 1.1 Problem Statement
Campus stationery and photocopy shops operate in high-density, chaotic environments characterized by:
- **Physical Counter Bottlenecks**: Students crowd around counters waiting to submit files and collect prints.
- **Security & Hygiene Risks**: Handing over USB flash drives to shared shop PCs frequently transmits malware across campus.
- **Disorganized Channels**: Forwarding files via personal WhatsApp numbers or email leads to lost documents, misprints, lack of audit trails, and manual accounting discrepancies.
- **Manual Payment Verification**: Constant interruptions to check UPI SMS or collect cash slow down shop operations.

### 1.2 Product Vision
CampusPrint is a **multi-tenant, cloud-orchestrated stationery automation platform**. It provides:
1. A **frictionless mobile web app (PWA)** where students scan a shop QR code, upload documents from their phones, select custom print specifications, pay digitally, and receive an estimated pickup time and collection token.
2. A **desktop print agent** running on the shop counter PC that communicates with the cloud backend exclusively via outbound HTTPS, claiming print jobs and spooling them to local printers with automatic separator cover pages.
3. A **real-time operations & management dashboard** for shop owners to monitor queues, verify payments, configure rates, and manage hardware.

---

## 2. User Personas & Core Journeys

```mermaid
flowchart LR
    Student["Student (Mobile PWA)"] -->|1. Upload & Pay| Cloud["CampusPrint Cloud Backend"]
    Cloud -->|2. Job Queued| Agent["Shop PC Print Agent"]
    Agent -->|3. Spool Print & Separator| Printer["Physical OS Printers"]
    Manager["Shop Staff / Owner"] -->|Monitor / Verify / Handover| Cloud
    Printer -->|Printed Stack| Manager
    Manager -->|Token Match Handover| Student
```

### 2.1 Student / Customer
* **Profile**: University student needing course notes, assignments, or lab manuals printed quickly between classes.
* **Core Journey**:
  1. Arrives at shop or scans counter QR code (`/s/:slug`).
  2. Authenticates via Google Sign-In (one-time phone/WhatsApp profile capture).
  3. Uploads PDF or image documents (or receives via Android Share Target).
  4. Configures options: Color mode, Duplex mode, Orientation, Copies.
  5. Reviews transparent price quote and estimated wait time.
  6. Pays via Direct UPI QR, Razorpay Online Gateway, or Pay at Desk.
  7. Receives a unique daily 5-character token (e.g. `2381A`).
  8. Tracks live queue position on phone; receives Web Push notification when ready.
  9. Collects prints from counter staff by showing the token.

### 2.2 Shop Owner / Manager (Single Operator Model)
* **Profile**: Business proprietor and counter operator.
* **Operational Scope**: As of now, there is **no separate shop staff user**; there is **only the shop owner**. All counter duties (payment verification, collection, queue management) and administrative tasks (printer setup, pricing, pairing) are operated directly by the shop owner. Separate staff sub-roles and invitations are deferred.
* **Core Journey**:
  1. Opens `/manager/:slug` on shop tablet or counter PC.
  2. Reviews pending payments (verifies incoming UPI payments or collects desk cash).
  3. Confirms payment with one tap, immediately releasing the job to the print queue.
  4. Observes printers automatically spooling jobs.
  5. Picks up completed physical prints, identified by the printed A4 separator page bearing the token and student name.
  6. When student presents token, hands over prints and clicks "Mark Collected".
  7. Generates a one-time 8-character pairing code for the shop desktop agent.
  8. Configures page rates, tiered pricing rules, shop UPI VPA, and Razorpay API credentials.
  9. Configures discovered OS printers (maps paper trays, sets Color/Duplex capabilities).
  10. Reviews daily financial totals, method-by-method revenue, and printer performance.

### 2.3 Shop Staff / Counter Operator (Deferred / Future Phase)
* **Status**: Deferred. Not active in current production.
* **Planned Scope**: Delegation of counter operations (payments, collection) without granting access to sensitive shop credentials or payout settings.

### 2.4 Super-Admin (Platform Operator)
* **Profile**: Platform administrator running CampusPrint across multiple colleges and campuses.
* **Core Journey**:
  1. Accesses `/admin` portal (gated by `SUPER_ADMIN_EMAILS`).
  2. Onboards new copy shops: defines shop name, custom slug, and primary owner email.
  3. Activates, monitors, or suspends shop subscriptions.

### 2.5 Desktop Print Agent (System Actor)
* **Profile**: Headless/desktop Electron service running on shop PC connected via USB/LAN to printers.
* **Core Journey**:
  1. Pairs with shop via one-time pairing code; securely stores secret in OS credential vault (`safeStorage`).
  2. Detects local OS printers and reports capabilities to cloud backend.
  3. Runs independent polling loops per active printer (every 2 seconds).
  4. Atomically leases print jobs using `FOR UPDATE SKIP LOCKED`.
  5. Downloads PDFs over HTTPS, renders an A4 separator page, and spools job to OS print driver.
  6. Reports job completion (`READY`) or hardware errors (`NEEDS_REVIEW`).

---

## 3. System Architecture & Critical Invariants

```mermaid
graph TD
    subgraph Client Tier
        SPA["React 18 PWA (Student & Manager)"]
        Agent["Electron Desktop Agent (Shop PC)"]
    end

    subgraph Cloud Infrastructure
        Fastify["Fastify 5 API Gateway (Node 22)"]
        Reaper["Background Lease Reaper & Retention"]
        DB[(PostgreSQL 16 Multi-Tenant DB)]
    end

    subgraph External Integrations
        Google["Google Identity Services (OAuth2)"]
        Razorpay["Razorpay Payment Links API"]
        Push["Web Push VAPID Service"]
    end

    SPA -->|HTTPS /api/*| Fastify
    Agent -->|Outbound HTTPS Polling| Fastify
    Fastify -->|OAuth Verification| Google
    Fastify -->|REST / Webhooks| Razorpay
    Fastify -->|Push Payload| Push
    Fastify -->|cp_app: RLS Enforced| DB
    Reaper -->|cp_worker: BYPASSRLS| DB
```

### 3.1 Critical Business Invariants
1. **Zero-Trust Client Payments**: No print job may enter `QUEUED` status based solely on client-side status signals. State transition to `QUEUED` strictly requires:
   - Verified server-side Razorpay polling response,
   - Cryptographically verified Razorpay Webhook HMAC (`crypto.timingSafeEqual`), OR
   - Explicit counter staff approval in `/manager`.
2. **Database-Level Multi-Tenant Isolation**: Multi-tenancy is enforced by PostgreSQL Row-Level Security (RLS) policies on `shop_id`. Application requests execute under role `cp_app` with session variables (`app.shop_id` or `app.user_id`). The bypass role `cp_worker` is strictly prohibited in user request handlers.
3. **Outbound-Only Agent Networking**: The desktop agent must never open listening ports on the shop PC. All agent communication is outbound HTTPS to the cloud backend.
4. **Atomic Exactly-Once Print Claims**: Job claims execute via PL/pgSQL `claim_next_order()` using `FOR UPDATE SKIP LOCKED`. Only one worker can claim a job. Claims carry a 5-minute renewable lease.
5. **Non-Interruptible Printing**: Orders in `PRINTING` status cannot be cancelled or put on hold. Attempts to modify `PRINTING` orders return HTTP `409 Conflict`.
6. **Physical Separation via Separator Cover Pages**: Every physical print job spooled by the agent must be prepended with an auto-generated A4 separator page clearly displaying the order token, customer name, file count, and page total to prevent counter handover mix-ups.

---

## 4. Detailed Functional Specifications

### 4.1 Student Experience & Order Lifecycle

```mermaid
stateDiagram-v2
    [*] --> DRAFT: Upload Files
    DRAFT --> AWAITING_PAYMENT: Pay Online (Razorpay)
    DRAFT --> PAYMENT_PENDING: Pay Direct UPI / Pay at Desk
    
    AWAITING_PAYMENT --> QUEUED: Gateway Confirmed (Poll / Webhook)
    AWAITING_PAYMENT --> CANCELLED: Expired / Cancelled
    
    PAYMENT_PENDING --> QUEUED: Staff Confirmed
    PAYMENT_PENDING --> CANCELLED: Staff Rejected
    
    QUEUED --> PRINTING: Agent Atomic Claim (5 min lease)
    QUEUED --> ON_HOLD: Manager Pauses Order
    ON_HOLD --> QUEUED: Manager Resumes (Priority 1)
    
    PRINTING --> READY: Agent Print Success (Push Sent)
    PRINTING --> NEEDS_REVIEW: Agent Print Failure
    PRINTING --> QUEUED: Lease Expired (Attempts < 2)
    PRINTING --> NEEDS_REVIEW: Lease Expired (Attempts >= 2)
    
    NEEDS_REVIEW --> QUEUED: Manager Re-enqueues
    READY --> COLLECTED: Staff Handover
    COLLECTED --> [*]
    CANCELLED --> [*]
```

#### 4.1.1 Shop Discovery & Entry Point
- Students access the shop via `/s/:slug` (printed as a QR code at counter or flyers).
- The frontend fetches public shop details (`GET /api/s/:slug/info`): shop name, active payment methods, live prices, and pause status.
- If shop queue is `paused = true`, students can upload and prepare files, but payment submission is blocked with an informative message.

#### 4.1.2 Authentication & User Profile
- Google Sign-In using Google Identity Services (GSI).
- Backend verifies `idToken` via `google-auth-library` (must have `email_verified = true`).
- Sessions are issued as 32-byte cryptographically secure random tokens; only `SHA-256(token)` is stored in `sessions.token_hash`. Returned as `HttpOnly Secure SameSite=Lax` cookie.
- Mandatory one-time profile setup (`name`, `phone`) required before first order placement.

#### 4.1.3 File Ingestion & Security Validation
- Supported file formats: `.pdf`, `.jpg`, `.jpeg`, `.png`.
- Size limits: 20 MB per file, max 50 files per request.
- **Magic-byte validation**:
  - PDF: `%PDF` (`0x25 0x50 0x44 0x46`)
  - JPEG: `0xFF 0xD8 0xFF`
  - PNG: `0x89 0x50 0x4E 0x47`
- Image files are automatically converted into A4 PDFs via `pdf-lib` preserving aspect ratio.
- Storage keys follow partitioned scheme: `shops/<shopId>/<orderId>/<fileId>-original.<ext>` and `shops/<shopId>/<orderId>/<fileId>.pdf`.

#### 4.1.4 Configuration Options & Dynamic Pricing
- Per-file configurable properties:
  - Color mode: Black & White (`bw`) vs. Full Color (`color`).
  - Duplex mode: Single-sided (`single`) vs. Double-sided (`double`).
  - Orientation: Portrait vs. Landscape.
  - Copies: Integer between 1 and 99.
- Dynamic Quote Calculation:
  $$\text{Total Price} = \sum_{\text{files}} (\text{Pages} \times \text{Copies} \times \text{Rate}_{\text{color mode}})$$
- Wait time estimation based on queue page count and online printer throughput.

#### 4.1.5 Payment Processing
- **Direct UPI**: Frontend renders dynamic UPI deep-link QR code (`upi://pay?pa=<vpa>&pn=<shopName>&am=<amount>&tn=<orderId>&cu=INR`). Student scans, pays, and clicks "I've Paid", moving order to `PAYMENT_PENDING`.
- **Razorpay Payment Links**: Backend creates hosted link via Razorpay REST API. Student redirected in new tab. Order moves to `AWAITING_PAYMENT`. Backend automatically polls status on `GET /api/orders/:id` (rate-limited to 5s intervals). Webhook HMAC verified at `/api/webhooks/razorpay/:shopId`.
- **Pay at Desk**: Fast-track order submission moving directly to `PAYMENT_PENDING` for physical cash/UPI settlement at pickup.

#### 4.1.6 Token Generation & Collection
- Upon entering `QUEUED`, an alphanumeric 5-character token (e.g. `1042A`) is assigned.
- Tokens reset each calendar day per shop and are unique across all non-cancelled orders for that date.
- Real-time queue tracker indicates current position (e.g. "2nd in line").
- Web Push notification dispatched when agent marks order `READY`.

---

### 4.2 Shop Operations Dashboard (`/manager/:slug`)

#### 4.2.1 Real-time Queue Monitor
- Real-time queue view auto-refreshing every 3 seconds.
- Displays token, student name, page count, specifications badge, price, time in queue, and assigned printer.
- Prominent Red Alert banner for `NEEDS_REVIEW` orders with one-click "Re-enqueue".
- Capacity warnings if color jobs are queued when no color printers are active.

#### 4.2.2 Payment Verification Center
- Filterable tabs: Pending, Paid, Cancelled.
- Pending tab aggregates all `direct_upi` and `pay_on_desk` orders.
- Staff action:
  - "Confirm Payment": Transitions order to `QUEUED`, writes staff `actor_id` to audit log, and invokes queue dispatcher.
  - "Reject Payment": Transitions order to `CANCELLED`.

#### 4.2.3 Queue Flow Controls
- **Hold / Resume**: Staff can pause queued jobs (e.g., student requested a delay). Resumed jobs enter with `priority = 1` jumping to the front of that printer's queue.
- **Cancel Order**: Only permitted on `DRAFT`, `AWAITING_PAYMENT`, `PAYMENT_PENDING`, `QUEUED`, or `ON_HOLD`. If Razorpay link was active, it is voided. Paid cancellations flag `refund_status = 'required'`.
- **Mark Collected**: One-click counter checkout moving `READY` → `COLLECTED`.

---

### 4.3 Shop Management & Configuration (Owner Only)

#### 4.3.1 Pricing & Operational Parameters
- Per-page rates: B&W rate (default ₹1.00), Color rate (default ₹5.00).
- Payment method switches: Enable/Disable Razorpay, Direct UPI, Pay at Desk.
- Emergency Queue Pause switch (stops new orders from entering `QUEUED`).
- UPI VPA ID configuration.

#### 4.3.2 Encrypted Payment Secrets
- Interface to save Razorpay Key ID, Key Secret, and Webhook Secret.
- Encrypted via AES-256-GCM using `SECRETS_MASTER_KEY`.
- Masked display: Only last 4 characters of Key ID visible; secrets never returned to browser.

#### 4.3.3 Printer Management
- Lists all printers discovered by the Electron agent.
- Settings: Display Name, Supports Color, Supports Duplex, Enabled toggle.
- Printer Drain button: Disables printer and automatically reallocates its pending queue to other online printers.
- Test Print Trigger: Dispatches test pattern print to verify alignment and ink levels.

#### 4.3.4 Staff Access & Invitations
- Owner invites staff members by email address.
- Invites tracked in `shop_invites`; converted to `shop_members` when the user logs in via Google.
- Revoke staff member membership.

#### 4.3.5 Agent Pairing Management
- One-click "Generate Pairing Code": Creates an 8-character code valid for 10 minutes.
- Displays list of paired counter PCs with last heartbeat timestamp.
- Remote revocation: Immediately invalidates the agent's key hash in database.

---

### 4.4 Desktop Print Agent (Shop PC)

#### 4.4.1 Architecture & Pairing Lifecycle
- Built with Electron & TypeScript. Runs in system tray on Windows counter PCs.
- **Pairing View**: Displayed on fresh install. Prompts for 8-character pairing code and friendly PC name.
- Agent calls `POST /api/agent/pair`. Backend consumes one-time code and returns raw secret key once.
- Agent saves raw key using Electron `safeStorage` (encrypted via Windows DPAPI).
- Subsequent launches load key from `safeStorage` and transition straight to operational status.

#### 4.4.2 Hardware Synchronization Loop (10s Interval)
- Executes OS command to query printers:
  - Windows: `Get-Printer | Select-Object Name` via PowerShell.
  - Linux/macOS: `lpstat -p` via CUPS.
- Reports printer list to `POST /api/agent/printers/report`.
- Fetches shop configuration from `GET /api/agent/config`.
- Dynamically spawns or terminates worker loops matching enabled printers.

#### 4.4.3 Worker Polling Loop (2s Interval per Printer)
- Emits throttled heartbeat to `POST /api/agent/heartbeat`.
- Checks for pending test prints; if present, processes immediately.
- Calls `POST /api/agent/claim { printerId }`:
  - If claimed: Enters 5-minute lease, streams PDF via `GET /api/agent/files/:fileId`.
  - Builds A4 separator cover page.
  - Spools merged PDF to OS printer driver via Electron `webContents.print({ silent: true, deviceName })`.
  - On print success: Calls `POST /api/agent/complete` → order marked `READY`.
  - On driver error / jam: Calls `POST /api/agent/fail` with error string → printer auto-disabled, order marked `NEEDS_REVIEW`.

---

### 4.5 Automated Background Engine & Maintenance

```mermaid
flowchart TD
    subgraph Lease Reaper (Every 10s)
        R1[Scan Expired Leases > 5 min] --> R2{Attempts < 2?}
        R2 -- Yes --> R3[Reset to QUEUED & Re-enqueue]
        R2 -- No --> R4[Mark NEEDS_REVIEW]
        R5[Scan Offline Printers Heartbeat > 30s] --> R6[Rebalance Orders to Active Printers]
    end

    subgraph File Retention (Every 10m)
        F1[Scan Orders in Terminal Status > 24h] --> F2[Delete Original Upload from Disk]
        F2 --> F3[Delete Converted PDF from Disk]
        F3 --> F4[Mark purged_at = NOW]
    end

    subgraph Order Expiry (Every 5m)
        E1[Scan DRAFT Orders > 24h] --> E2[Mark EXPIRED]
        E3[Scan AWAITING_PAYMENT > 30m] --> E4[Mark CANCELLED & Void Link]
    end
```

1. **Lease Reaper (`reaper.ts`)**:
   - Executes every 10 seconds via `workerPool`.
   - Calls `reap_expired_leases()` PL/pgSQL function.
   - Resets failed or crashed `PRINTING` jobs back to `QUEUED` if attempts < 2; sets to `NEEDS_REVIEW` if attempts $\ge 2$.
   - Re-enqueues unassigned or orphaned jobs to capable active printers.
   - Detects printers whose heartbeats are older than 30s and rebalances their queued orders.
2. **Order Expiry Sweep**:
   - Sweeps every 5 minutes.
   - Automatically marks abandoned `DRAFT` orders older than 24 hours as `EXPIRED`.
   - Cancels uncompleted `AWAITING_PAYMENT` orders older than 30 minutes.
3. **Automated File Retention Cleaner (`retention.ts`)**:
   - Executes every 10 minutes via `workerPool`.
   - Scans orders in terminal statuses (`READY`, `COLLECTED`, `CANCELLED`, `FAILED`, `EXPIRED`) older than 24 hours.
   - Safely removes original files and converted PDFs from physical storage.
   - Sets `purged_at = NOW()` and nullifies file keys, retaining immutable audit rows in `order_events`.

---

### 4.6 Super-Admin Portal (`/admin`)
- Accessible only to accounts in `SUPER_ADMIN_EMAILS`.
- Displays global overview of all registered campus shops.
- Provision new shops:
  - Validates URL slug (letters, numbers, hyphens; reserved routes blocked).
  - Assigns shop name and initial owner email.
- Emergency tenant killswitch: One-click suspension/activation of any shop.

---

## 5. Data Model & Security Specifications

### 5.1 Entity Relationship Diagram

```mermaid
erDiagram
    users ||--o{ sessions : owns
    users ||--o{ shop_members : participates
    users ||--o{ orders : places
    users ||--o{ push_subscriptions : registers
    
    shops ||--o{ shop_members : has
    shops ||--o{ shop_settings : configures
    shops ||--o{ shop_secrets : protects
    shops ||--o{ shop_invites : issues
    shops ||--o{ agents : authorizes
    shops ||--o{ printers : owns
    shops ||--o{ orders : processes
    
    agents ||--o{ agent_pairing_codes : creates
    agents ||--o{ printers : reports
    
    orders ||--o{ order_files : contains
    orders ||--o{ payments : generates
    orders ||--o{ order_events : logs
    orders }o--|| printers : assigned_to
```

### 5.2 Core Schema Definitions

| Table | Description | Primary Isolation Mechanism |
|---|---|---|
| `users` | Global user profiles (Google OAuth identity, phone). | Self-access policy via `app_user_id()`. |
| `sessions` | Active login sessions; stores `token_hash` (SHA-256). | Resolved via SECURITY DEFINER `auth_find_session()`. |
| `shops` | Multi-tenant shop entities. | Public read for active shops; owner/staff write. |
| `shop_members` | Role mappings (`owner` vs. `staff`). | RLS: `shop_id = app_shop_id()`. |
| `shop_settings` | Per-shop key-value configuration. | RLS: `shop_id = app_shop_id()`; students read pricing. |
| `shop_secrets` | AES-256-GCM encrypted Razorpay API credentials. | RLS: `shop_id = app_shop_id()`; never exposed to students. |
| `printers` | Discovered OS hardware and capabilities. | RLS: `shop_id = app_shop_id()`. |
| `orders` | Central order state machine and token store. | Composite RLS: student owns row OR staff in shop. |
| `order_files` | File metadata, print options, relative storage keys. | RLS: `order_id` composite check; locked post-DRAFT. |
| `payments` | Payment attempts, gateway links, UTR, confirmation. | RLS: student reads own; staff confirms in shop. |
| `order_events` | Append-only audit trail for all order transitions. | RLS: `shop_id = app_shop_id()`; immutable. |
| `agents` | Paired Electron desktop installations (`key_hash`). | Resolved via SECURITY DEFINER `auth_agent()`. |

---

## 6. Non-Functional Requirements & Key Metrics

### 6.1 Performance Benchmarks
- **Claim Polling Latency**: `claim_next_order()` execution time $< 15\text{ ms}$ under 50 concurrent polling workers.
- **Quote Calculation**: Response delivered $< 100\text{ ms}$ from upload completion.
- **PDF File Download**: Agent streaming download starts $< 200\text{ ms}$ after claim confirmation.
- **Queue Auto-Refresh**: Manager queue dashboard polling cycle of 3s with $< 50\text{ ms}$ query response.

### 6.2 Security & Compliance
- **Session Token Protection**: Raw tokens exist only in client browser cookies (`HttpOnly Secure SameSite=Lax`). Backend stores strictly SHA-256 hashes.
- **Zero Raw Agent Secrets**: Desktop agents store keys via OS credential manager (`safeStorage`). Database stores only SHA-256 hashes.
- **Tenant Leakage Immunity**: Row-Level Security enforced at the Postgres engine level. Unit and smoke tests verify that cross-shop API calls return HTTP 404 (preventing slug/ID enumeration).
- **Payment Signature Verifications**: Razorpay webhooks enforce timing-safe HMAC-SHA256 signature verification. Unauthenticated webhook calls return HTTP 401.

### 6.3 Operational Reliability
- **Network Resilience**: Desktop agent gracefully reconnects and buffers worker loops during shop internet dropouts.
- **Crash Recovery**: If shop PC crashes during print job, background reaper recovers the order within 5 minutes, routing it to an alternate printer or manager review.
- **Zero Data Bloat**: Automated retention worker guarantees storage disk utilization is kept strictly bounded by purging completed jobs after 24 hours.

---

## 7. Open Questions & Future Enhancements

| Item | Context | Future Recommendation |
|---|---|---|
| **UTR Verification** | Direct UPI allows clicking "I've Paid" without entering UTR number. | Add optional/mandatory 12-digit UTR input field on `PaymentScreen.tsx` for counter staff reconciliation. |
| **Automated Refunds** | Cancelled paid orders are flagged `refund_status = 'required'` without auto-refund. | Integrate Razorpay Refund API (`POST /v1/payments/:id/refund`) triggered on staff cancellation. |
| **WhatsApp Notifications** | Push notifications require browser permissions which some mobile users dismiss. | Add official WhatsApp Business Cloud API / Twilio gateway to send token & pickup alerts via WhatsApp. |
| **Device Rate Limiting** | Prevent denial-of-service spam uploads from malicious users. | Implement Fastify rate-limiting middleware restricting unauthenticated uploads to max 3 orders/device/hour. |
