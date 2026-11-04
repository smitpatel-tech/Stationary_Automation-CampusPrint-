/**
 * gateway.ts — Razorpay Payment Links integration.
 *
 * Per-shop Razorpay keys are loaded from shop_secrets (AES-256-GCM encrypted).
 * If a shop has no Razorpay keys, createPaymentLink() throws — callers must
 * return 400 instead of falling back to mock mode (mock provider is removed).
 *
 * Encryption scheme:
 *   ciphertext format (hex): <iv:24hex><authTag:32hex><ciphertext:hex>
 *   Key = SECRETS_MASTER_KEY (64 hex chars = 32 bytes).
 */

import crypto      from 'node:crypto';
import { config }  from './config.js';
import postgres    from 'postgres';

const API_BASE = 'https://api.razorpay.com/v1';

// ── AES-256-GCM helpers ───────────────────────────────────────────────────────

export function encryptSecret(plaintext: string): string {
  const key = Buffer.from(config.secretsMasterKey, 'hex');
  const iv  = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc  = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag  = cipher.getAuthTag();
  return iv.toString('hex') + tag.toString('hex') + enc.toString('hex');
}

export function decryptSecret(ciphertext: string): string {
  const key  = Buffer.from(config.secretsMasterKey, 'hex');
  const iv   = Buffer.from(ciphertext.slice(0, 24), 'hex');
  const tag  = Buffer.from(ciphertext.slice(24, 56), 'hex');
  const enc  = Buffer.from(ciphertext.slice(56), 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return decipher.update(enc) + decipher.final('utf8');
}

// ── Per-shop key loading ──────────────────────────────────────────────────────

export interface ShopSecrets {
  keyId:          string;
  razorpaySecret: string;
  webhookSecret:  string;
}

export async function loadShopSecrets(
  sql:    postgres.TransactionSql,
  shopId: string,
): Promise<ShopSecrets | null> {
  const [row] = await sql<[{
    razorpayKeyId:    string | null;
    razorpaySecretEnc: string | null;
    webhookSecretEnc:  string | null;
  }?]>`
    SELECT razorpay_key_id, razorpay_secret_enc, webhook_secret_enc
    FROM   shop_secrets
    WHERE  shop_id = ${shopId}
  `;

  if (!row?.razorpayKeyId || !row.razorpaySecretEnc) {
    return null;
  }

  return {
    keyId:          row.razorpayKeyId,
    razorpaySecret: decryptSecret(row.razorpaySecretEnc),
    webhookSecret:  row.webhookSecretEnc ? decryptSecret(row.webhookSecretEnc) : '',
  };
}

// ── Auth header builder ───────────────────────────────────────────────────────

function authHeader(keyId: string, secret: string): string {
  return 'Basic ' + Buffer.from(`${keyId}:${secret}`).toString('base64');
}
// ── API types ─────────────────────────────────────────────────────────────────

interface RzPaymentLink {
  id:        string;
  short_url: string;
  status:    'created' | 'partially_paid' | 'expired' | 'cancelled' | 'paid';
}

// ── Payment Link creation ─────────────────────────────────────────────────────

export interface CreateLinkParams {
  amountRupees: number;
  token:        string;
  orderId:      string;
  customerName: string;
  email:        string;
  phone?:       string | null;
  callbackUrl:  string;
}

export async function createPaymentLink(
  secrets: ShopSecrets,
  p:       CreateLinkParams,
): Promise<{ id: string; shortUrl: string }> {
  const res = await fetch(`${API_BASE}/payment_links`, {
    method:  'POST',
    headers: {
      Authorization:  authHeader(secrets.keyId, secrets.razorpaySecret),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      amount:          Math.round(p.amountRupees * 100), // paise
      currency:        'INR',
      accept_partial:  false,
      description:     `CampusPrint order ${p.token}`,
      customer: {
        name:    p.customerName,
        email:   p.email,
        contact: p.phone ?? '',
      },
      notify:          { sms: false, email: false },
      reminder_enable: false,
      callback_url:    p.callbackUrl,
      callback_method: 'get',
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Razorpay ${res.status}: ${body}`);
  }

  const data = await res.json() as RzPaymentLink;
  return { id: data.id, shortUrl: data.short_url };
}

// ── Payment Link status check ─────────────────────────────────────────────────

export async function fetchLinkStatus(
  secrets: ShopSecrets,
  id:      string,
): Promise<'paid' | 'pending' | 'expired'> {
  const res = await fetch(`${API_BASE}/payment_links/${id}`, {
    headers: { Authorization: authHeader(secrets.keyId, secrets.razorpaySecret) },
  });

  if (!res.ok) return 'pending'; // transient Razorpay error — keep polling

  const data = await res.json() as RzPaymentLink;
  if (data.status === 'paid')                                   return 'paid';
  if (data.status === 'expired' || data.status === 'cancelled') return 'expired';
  return 'pending';
}


// ── Payment Link cancellation ─────────────────────────────────────────────────

/**
 * Cancels (voids) an open Razorpay Payment Link so the student cannot pay it.
 * Called when staff cancels an AWAITING_PAYMENT order.
 * Razorpay returns 200 even if the link is already cancelled — idempotent.
 */
export async function voidPaymentLink(
  secrets: ShopSecrets,
  linkId:  string,
): Promise<void> {
  const res = await fetch(`${API_BASE}/payment_links/${linkId}/cancel`, {
    method:  'POST',
    headers: { Authorization: authHeader(secrets.keyId, secrets.razorpaySecret) },
  });
  // 400 = already cancelled/paid — treat as success
  if (!res.ok && res.status !== 400) {
    const body = await res.text();
    console.error(`[gateway] voidPaymentLink ${linkId} failed: ${res.status} ${body}`);
  }
}
// ── Webhook signature verification ────────────────────────────────────────────

export function verifyWebhookSignature(
  rawBody:   string,
  signature: string,
  secret:    string,
): boolean {
  const expected = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(
      Buffer.from(signature, 'hex'),
      Buffer.from(expected, 'hex'),
    );
  } catch {
    return false;
  }
}
