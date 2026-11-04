# File Handling

## Supported File Types

| Type | Magic bytes | Notes |
|------|-------------|-------|
| PDF | `%PDF` (`0x25 0x50 0x44 0x46`) | Multi-page, stored as-is |
| JPEG | `0xFF 0xD8 0xFF` | Converted to A4 PDF |
| PNG | `0x89 0x50 0x4E 0x47` | Converted to A4 PDF |

Type is detected from **magic bytes**, not the filename or MIME type header.

Source: [`filePipeline.ts`](../backend/src/filePipeline.ts)

## Upload Limits

| Limit | Value | Where enforced |
|-------|-------|----------------|
| Max file size | 20 MB per file | `@fastify/multipart` plugin + explicit byte-length check |
| Max files per request | 50 | `@fastify/multipart` plugin |
| Max pages per order | 200 | Checked in `GET /api/orders/:id/quote` |
| Allowed types | PDF, JPG, PNG | Magic-byte check in `processUpload()` |

## Upload Flow

```
POST /api/orders/:orderId/files
  │
  ├── Guard: sessionGuard (student session) + order ownership via RLS
  ├── Guard: order must be in DRAFT or AWAITING_PAYMENT
  │
  └── For each multipart file part:
        │
        ├── toBuffer() — read entire file into memory
        ├── detectFileType(bytes) — magic-byte check → reject if unknown
        ├── processUpload(shopId, orderId, fileId, filename, bytes)
        │     ├── storage.put(storage_key, bytes)  (raw file)
        │     ├── if image: imageToPdf() → storage.put(pdf_key, pdfBytes)
        │     └── countPages() → PDFDocument.load().getPageCount()
        │
        ├── INSERT INTO order_files (storage_key, pdf_key, defaults: bw, single, portrait, 1 copy)
        └── syncOrderFlags(orderId) — recompute requires_color / requires_duplex
```

Source: [`ordersRoutes.ts`](../backend/src/routes/ordersRoutes.ts), [`filePipeline.ts`](../backend/src/filePipeline.ts)

## Storage Interface

File I/O is fully abstracted through the `Storage` interface in [`storage.ts`](../backend/src/storage.ts):

```ts
interface Storage {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  stream(key: string): Promise<Readable>;   // for HTTP streaming
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  resolve(key: string): string;             // absolute path (local only)
}
```

The current implementation is `LocalDiskStorage`, which resolves keys relative to `config.uploadsDir` (defaults to `uploads/` relative to cwd, overridable via `UPLOADS_DIR` env var).

> [!TIP]
> Swapping in an S3/R2 implementation requires only a new `Storage` class — no route code changes needed.

## Storage Key Format

Keys are **relative** strings (not absolute paths). They look like:

```
shops/<shopId>/<orderId>/<fileId>-original.<ext>   ← raw upload  (storage_key)
shops/<shopId>/<orderId>/<fileId>.pdf               ← print-ready (pdf_key)
```

These values are stored in `order_files.storage_key` and `order_files.pdf_key`. They are never returned in student-facing API responses.

## Local Disk Layout

```
<UPLOADS_DIR>/
└── shops/
    └── {shopId}/
        └── {orderId}/
            ├── {fileId}-original.pdf          ← PDFs: original stored here
            ├── {fileId}-original.jpg          ← JPEG: original stored here
            ├── {fileId}.pdf                   ← JPEG/PNG: A4 converted PDF
            └── {fileId}-original.png          ← PNG: original stored here
```

Path traversal is prevented in `LocalDiskStorage.resolve()`: keys containing `..` throw an error; leading slashes are stripped.

## Image → PDF Conversion

**Implemented in**: [`filePipeline.ts`](../backend/src/filePipeline.ts)

- Uses `pdf-lib`.
- Page size: A4 (`595.28 × 841.89` pt) — portrait or landscape based on the `orientation` option.
- Image is centered with a 24pt margin and scaled to fit (aspect ratio preserved).
- Conversion happens at upload time (not at print time).

> [!NOTE]
> **Known gap**: If a student uploads an image and then changes orientation via the options screen, the stored PDF is **not** reconverted. The agent will use the original portrait-converted PDF. The `orientation` field in the DB reflects the user's setting but does not trigger re-conversion.

## Page Counting

- **PDF**: `PDFDocument.load(bytes, { ignoreEncryption: true }).getPageCount()`. Encrypted/corrupt PDFs throw and the upload is rejected.
- **Images**: Always 1 page.

## Access Control

| Path | Who can access | Mechanism |
|------|----------------|-----------|
| `<UPLOADS_DIR>/shops/...` | Server process only | No HTTP route exposes raw uploads |
| `GET /api/agent/files/:fileId` | Agent only | `agentGuard`; order must be in `PRINTING` status |

Students have **no direct URL** to download their uploaded files. The `fileId` URL parameter is **never used to build a filesystem path** — the backend always resolves the storage key via `SELECT pdf_key FROM order_files WHERE id = ?` using the agent's shop context (RLS scoped).

## Agent File Access

The agent downloads PDFs from the backend over HTTPS using `GET /api/agent/files/:fileId` (guarded by `agentGuard`). The backend streams the file via `storage.stream(pdf_key)`.

```
Agent (Shop PC)                           Backend (VPS)
──────────────                            ─────────────
GET /api/agent/files/:fileId  ──────────► DB lookup → pdf_key
Authorization: Bearer <key>               storage.stream(pdf_key)
                              ◄──────────  PDF bytes (Content-Type: application/pdf)
Save to OS temp dir
Read temp file → merge PDFs
Print → delete temp file (finally)
```

**Security properties:**
- The `fileId` URL parameter is never used to construct a path — prevents path traversal.
- Only `PRINTING` status orders' files are served — prevents downloading unpaid/draft files.
- `Cache-Control: no-store` prevents proxy caching.
- Agent saves to `os.tmpdir()` and deletes in a `finally` block.

Works identically in local dev (`http://127.0.0.1:3001`) and production (HTTPS VPS).

## Agent Output Files

```
agent/
└── printed/
    └── {printerName}/
        ├── {token}.pdf         ← merged PDF (separator + all order files)
        └── {token}.json        ← sidecar: token, orderId, printerId, files[], printedAt
```

These files are written by the agent process on the shop PC — they never touch the backend VPS.

## File Retention

**Planned (Stage 8).** A worker-pool retention job will delete files for orders finalized more than `shop_settings.retention_hours` (default 24) hours ago, then set `orders.files_deleted_at`. The `idx_orders_retention` partial index supports this sweep.

Currently, uploaded files accumulate indefinitely.
