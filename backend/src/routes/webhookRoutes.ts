/**
 * routes/webhookRoutes.ts
 *
 * POST /api/webhooks/razorpay/:shopId — receives Razorpay webhook events.
 *
 * Configure in Razorpay Dashboard → Webhooks → Add webhook:
 *   URL:    https://<your-domain>/api/webhooks/razorpay/<shopId>
 *   Events: payment_link.paid
 *   Secret: the shop's webhook secret (stored AES-256-GCM encrypted in shop_secrets)
 *
 * HMAC verification is MANDATORY — requests without a valid signature are rejected 401.
 * The shop's own webhook secret is loaded per-request from shop_secrets.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { withShop, appPool }     from '../db.js';
import { loadShopSecrets, verifyWebhookSignature } from '../gateway.js';
import { enqueueOrder }          from '../queue.js';

export async function webhookRoutes(app: FastifyInstance): Promise<void> {

  // Raw body is required for HMAC verification. Register a raw content-type parser
  // scoped to this plugin so it doesn't affect other routes.
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (_req: FastifyRequest, body: string, done) => done(null, body)
  );

  // POST /api/webhooks/razorpay/:shopId ──────────────────────────────────────
  app.post<{ Params: { shopId: string } }>(
    '/api/webhooks/razorpay/:shopId',
    async (request, reply) => {
      const rawBody = request.body as string;
      const sig     = (request.headers['x-razorpay-signature'] as string) ?? '';
      const { shopId } = request.params;

      // Validate shopId is a UUID format to prevent SQL injection path
      if (!/^[0-9a-f-]{36}$/i.test(shopId)) {
        return reply.code(400).send({ error: 'Invalid shopId' });
      }

      // Load this shop's decrypted webhook secret.
      let secrets;
      try {
        secrets = await withShop(shopId, async (sql) => loadShopSecrets(sql, shopId));
      } catch {
        secrets = null;
      }

      if (!secrets) {
        return reply.code(401).send({ error: 'Webhook not configured for this shop' });
      }

      if (!secrets.webhookSecret) {
        return reply.code(401).send({ error: 'Webhook secret not configured for this shop' });
      }

      // Verify HMAC signature (mandatory in production)
      if (!sig || !verifyWebhookSignature(rawBody, sig, secrets.webhookSecret)) {
        return reply.code(401).send({ error: 'Invalid webhook signature' });
      }

      let event: Record<string, unknown>;
      try { event = JSON.parse(rawBody); }
      catch { return reply.code(400).send({ error: 'Invalid JSON' }); }

      // payment_link.paid — move order to QUEUED automatically
      if (event.event === 'payment_link.paid') {
        const payload    = event.payload as Record<string, unknown>;
        const linkEntity = (payload['payment_link'] as Record<string, unknown>)?.entity as Record<string, unknown>;
        const linkId     = linkEntity?.id as string | undefined;

        if (linkId) {
          await withShop(shopId, async (sql) => {
            // Idempotency: find a payment for THIS shop with this gateway link id
            // that is still pending (not already paid). If it's already paid, no-op.
            const [pay] = await sql<[{ id: string; orderId: string }?]>`
              SELECT id, order_id FROM payments
              WHERE  shop_id = ${shopId}::uuid
                AND  gateway_payment_link_id = ${linkId}
                AND  status != 'paid'
            `;

            if (pay) {
              await sql`
                UPDATE payments SET status = 'paid'
                WHERE  id = ${pay.id}::uuid
              `;
              // Use enqueueOrder so the order gets assigned to the best available printer.
              await enqueueOrder(sql, pay.orderId, {
                actorType:           'gateway',
                allowedFromStatuses: ['AWAITING_PAYMENT'],
              });
              console.log(`[webhook] payment_link.paid → order ${pay.orderId} → QUEUED`);
            }
          });
        }
      }

      return { ok: true };
    }
  );
}
