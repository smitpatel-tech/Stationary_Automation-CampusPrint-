/**
 * api.ts — typed API client that wraps fetch.
 *
 * - All requests use Authorization: Bearer <session_token> from localStorage.
 * - Manager routes use /api/shops/:slug/* — slug stored in campusprint_manager_slug.
 * - VITE_BACKEND_URL is empty in dev so the Vite proxy handles /api routing.
 *   Set it to the tunnel URL for Vercel/Netlify deployments.
 */

/** Custom error that carries the HTTP status code alongside the message. */
export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

const BASE = (import.meta.env.VITE_BACKEND_URL as string) || '';

// ─── Session token ─────────────────────────────────────────────────────────────
const TOKEN_KEY  = 'campusprint_token';
/** Key under which the manager's chosen shop slug is stored. */
const MGR_SLUG_KEY = 'campusprint_manager_slug';

function bearerHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'ngrok-skip-browser-warning': 'true',
  };
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
}

/** Returns the stored manager slug, or empty string if not set. */
export function getMgrSlug(): string {
  return localStorage.getItem(MGR_SLUG_KEY) ?? '';
}

/** Stores the manager slug (called after login / shop selection). */
export function setMgrSlug(slug: string): void {
  localStorage.setItem(MGR_SLUG_KEY, slug);
}

/** Builds a /api/shops/:slug/<path> URL using the stored slug. */
export function shopUrl(path: string): string {
  const slug = getMgrSlug();
  return `/api/shops/${slug}/${path.replace(/^\//, '')}`;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers = bearerHeaders();
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  let json: unknown;
  try { json = await res.json(); } catch { json = {}; }

  if (!res.ok) {
    const msg = (json as Record<string, unknown>)?.error ?? res.statusText;
    throw new ApiError(res.status, String(msg));
  }
  return json as T;
}

async function upload<T>(path: string, formData: FormData): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method:  'POST',
    headers: bearerHeaders(),
    body:    formData,
  });

  let json: unknown;
  try { json = await res.json(); } catch { json = {}; }

  if (!res.ok) {
    const msg = (json as Record<string, unknown>)?.error ?? res.statusText;
    throw new ApiError(res.status, String(msg));
  }
  return json as T;
}

export interface UploadProgressOptions {
  onProgress?: (loaded: number, total: number) => void;
  onXhrCreated?: (xhr: XMLHttpRequest) => void;
}

export function uploadWithProgress<T>(
  path: string,
  formData: FormData,
  options?: UploadProgressOptions
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    if (options?.onXhrCreated) {
      options.onXhrCreated(xhr);
    }

    xhr.open('POST', `${BASE}${path}`, true);

    const headers = bearerHeaders();
    for (const [key, value] of Object.entries(headers)) {
      xhr.setRequestHeader(key, value);
    }

    if (xhr.upload && options?.onProgress) {
      xhr.upload.onprogress = (e: ProgressEvent) => {
        if (e.lengthComputable) {
          options.onProgress?.(e.loaded, e.total);
        }
      };
    }

    xhr.onload = () => {
      let json: unknown;
      try {
        json = JSON.parse(xhr.responseText);
      } catch {
        json = {};
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(json as T);
      } else {
        const msg = (json as Record<string, unknown>)?.error ?? xhr.statusText ?? 'Upload failed';
        reject(new ApiError(xhr.status, String(msg)));
      }
    };

    xhr.onerror = () => {
      reject(new ApiError(0, 'Network connection error during upload'));
    };

    xhr.ontimeout = () => {
      reject(new ApiError(408, 'Upload request timed out'));
    };

    xhr.onabort = () => {
      reject(new ApiError(0, 'Upload cancelled'));
    };

    xhr.send(formData);
  });
}

export const api = {
  get:                <T>(path: string)                   => request<T>('GET',    path),
  post:               <T>(path: string, body?: unknown)   => request<T>('POST',   path, body),
  put:                <T>(path: string, body?: unknown)   => request<T>('PUT',    path, body),
  patch:              <T>(path: string, body?: unknown)   => request<T>('PATCH',  path, body),
  delete:             <T>(path: string)                   => request<T>('DELETE', path),
  upload:             <T>(path: string, fd: FormData)     => upload<T>(path, fd),
  uploadWithProgress: <T>(path: string, fd: FormData, opts?: UploadProgressOptions) =>
                        uploadWithProgress<T>(path, fd, opts),
};

// ─── Domain types ─────────────────────────────────────────────────────────────
export interface Student {
  id:                string;
  google_sub?:       string;
  googleSub?:        string;
  email:             string;
  name:              string;
  phone:             string | null;
  profile_complete?: boolean | number;
  profileComplete?:  boolean | number;
  created_at?:       number | string;
  createdAt?:        number | string;
}

export interface UploadedFile {
  id:        string;
  order_id:  string;
  filename:  string;
  type:      'pdf' | 'jpg' | 'png';
  page_count: number;
  color:     'bw' | 'color';
  duplex:    'single' | 'double';
  orientation: 'portrait' | 'landscape';
  copies:    number;
}

export interface Order {
  id:                    string;
  student_id:            string;
  token:                 string | null;
  status:                string;
  price:                 number;
  wait_estimate:         number;
  payment_provider:      string | null;
  requires_color:        number;
  requires_duplex:       number;
  claimed_by_printer_id: string | null;
  created_at:            number;
  printer_name?:         string | null;
  queuePosition?:        number;
  gateway_url?:          string | null;
}

// ─── Manager Types ────────────────────────────────────────────────────────────
export interface ManagerPrinter {
  id: string;
  name: string;
  display_name: string;
  supports_color: boolean | number;
  supports_duplex: boolean | number;
  os_printer_name: string | null;
  enabled: boolean | number;
  agent_reported: boolean | number;
  owner_configured: boolean | number;
  last_heartbeat: string | null;
  created_at: string;
  live_status: 'printing' | 'idle' | 'offline' | 'not_connected';
  is_printing: boolean;
  status: 'needs_setup' | 'configured';
}

export interface ManagerOrder extends Order {
  student_name: string;
  student_phone: string;
  printer_display_name?: string;
  pay_provider?: string;
  pay_status?: string;
  pay_utr?: string;
  files: UploadedFile[];
  totalPages: number;
  age_minutes: number;
  has_pdf: boolean;
}

export interface ShopMembership {
  shopId:    string;
  shopSlug:  string;
  shopCode?: string;
  shopName:  string;
  role:      'staff' | 'owner';
}

export interface DefaultShopInfo {
  id:   string;
  slug: string;
  code: string;
  name: string;
}

export interface AuthMeResponse {
  user:            Student;
  defaultShop?:    DefaultShopInfo | null;
  profileComplete: boolean;
  isSuperAdmin?:   boolean;
  memberships:     ShopMembership[];
}
