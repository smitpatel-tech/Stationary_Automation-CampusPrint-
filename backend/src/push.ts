/**
 * push.ts — VAPID key lifecycle + web push sender.
 *
 * VAPID keys are stored in platform_settings (global, not per-shop).
 * initVapid() is called at startup; it generates keys on first run and
 * persists them via the workerPool (BYPASSRLS).
 *
 * sendPushToUser() is fire-and-forget safe: call without await from hot paths.
 */

import webpush        from 'web-push';
import { workerPool }  from './db.js';
import postgres        from 'postgres';

let _vapidPublicKey = '';

export async function initVapid(): Promise<void> {
  // Use workerPool because platform_settings is not RLS-protected but
  // cp_app needs SECURITY DEFINER functions to touch it; easier to use workerPool.
  const rows = await workerPool<{ key: string; value: string }[]>`
    SELECT key, value FROM platform_settings
    WHERE  key IN ('vapid_public_key', 'vapid_private_key')
  `;

  let pub = rows.find(r => r.key === 'vapid_public_key')?.value  ?? '';
  let prv = rows.find(r => r.key === 'vapid_private_key')?.value ?? '';

  if (!pub || !prv) {
    const keys = webpush.generateVAPIDKeys();
    pub = keys.publicKey;
    prv = keys.privateKey;
    await workerPool`
      INSERT INTO platform_settings (key, value)
      VALUES ('vapid_public_key', ${pub}), ('vapid_private_key', ${prv})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
    `;
    console.log('[push] Generated new VAPID key pair');
  }

  _vapidPublicKey = pub;

  webpush.setVapidDetails(
    `mailto:admin@campusprint.app`,
    pub,
    prv,
  );
}

export function getVapidPublicKey(): string {
  return _vapidPublicKey;
}

export interface PushPayload {
  title:    string;
  body:     string;
  tag?:     string;
  orderId?: string;
}

/**
 * Send a push notification to every saved subscription for a user.
 * Silently removes stale subscriptions (410 Gone from the push service).
 * Never throws — always call fire-and-forget.
 *
 * Uses the passed sql transaction so it can be called from within a
 * withShop() context that already has the shop's push subscriptions visible.
 */
export async function sendPushToUser(
  sql:     postgres.TransactionSql,
  userId:  string,
  payload: PushPayload,
): Promise<void> {
  const subs = await sql<Array<{
    id: string; endpoint: string; p256dh: string; auth: string;
  }>>`
    SELECT id, endpoint, p256dh, auth
    FROM   push_subscriptions
    WHERE  user_id = ${userId}
  `;

  if (subs.length === 0) return;

  const body = JSON.stringify(payload);

  await Promise.allSettled(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          body,
          { TTL: 3600 },
        );
      } catch (err: unknown) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 410 || status === 404) {
          // Subscription expired — remove it
          await workerPool`DELETE FROM push_subscriptions WHERE id = ${sub.id}`;
          console.log(`[push] Removed stale subscription ${sub.id}`);
        } else {
          console.warn(`[push] Send failed (${status}):`, (err as Error).message);
        }
      }
    })
  );
}
