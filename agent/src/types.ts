// Shared types for the agent layer (Stage 0 — no DB yet, plain objects).

export type OrderStatus =
  | 'DRAFT'
  | 'AWAITING_PAYMENT'
  | 'PAYMENT_PENDING'
  | 'QUEUED'
  | 'PRINTING'
  | 'READY'
  | 'COLLECTED'
  | 'FAILED'
  | 'NEEDS_REVIEW'
  | 'CANCELLED'
  | 'EXPIRED';

export type FileColor = 'bw' | 'color';
export type FileDuplex = 'single' | 'double';
export type FileOrientation = 'portrait' | 'landscape';
export type FileType = 'pdf' | 'jpg' | 'png';

export interface OrderFile {
  id: string;
  orderId: string;
  filename: string;
  type: FileType;
  pageCount: number;
  color: FileColor;
  duplex: FileDuplex;
  orientation: FileOrientation; // only meaningful for images
  copies: number;
  /** Absolute path to the source file on disk (DRY_RUN only) */
  sourcePath?: string;
  pdfPath?: string;
}

export interface Order {
  id: string;
  studentId: string;
  studentName: string;
  token: string;
  status: OrderStatus;
  price: number;
  requiresColor: boolean;   // OR of all files' color flags
  requiresDuplex: boolean;  // OR of all files' duplex flags
  /** Which printer has an active lease on this order (null = unclaimed) */
  claimedByPrinterId: string | null;
  /** Unix ms — lease expires at this time */
  leaseExpiresAt: number | null;
  createdAt: number;
  files: OrderFile[];
}

export interface Printer {
  id: string;
  name: string;          // unique internal key — matches OS printer name in real mode
  displayName: string;
  supportsColor: boolean;
  supportsDuplex: boolean;
  osPrinterName: string | null;   // null → dry_run forced true
  dryRun: boolean;                // per-printer override
  enabled: boolean;
}
