/**
 * routes/shopRoutes.ts
 *
 * Public shop info — no auth required (shop must be active).
 *
 * GET /api/s/:slug/info — shop name, UPI ID, active payment providers, paused flag, prices, pricing rules
 *
 * Uses withUser with a temporary context: student settings RLS policy allows
 * reading price/payment settings for active shops.
 */

import type { FastifyInstance } from 'fastify';
import { appPool } from '../db.js';

export async function shopRoutes(app: FastifyInstance): Promise<void> {

  // GET /api/s/:slug/info ─────────────────────────────────────────────────────
  app.get<{ Params: { slug: string } }>(
    '/api/s/:slug/info',
    async (request, reply) => {
      const { slug } = request.params;

      // Fetch the shop (publicly readable for active shops, match by slug or 5-digit code)
      const identifier = slug.trim();
      const [shop] = await appPool<[{ id: string; name: string; slug: string; code: string }?]>`
        SELECT id, name, slug, code FROM shops
        WHERE  (lower(slug) = lower(${identifier}) OR code = ${identifier})
          AND  status = 'active'
      `;
      if (!shop) return reply.code(404).send({ error: 'Shop not found' });

      // Fetch settings — RLS allows reading pricing/payment keys for any active shop
      // (student_settings_read policy).
      const [rows, rules] = await Promise.all([
        appPool<{ key: string; value: string }[]>`
          SELECT key, value FROM shop_settings
          WHERE  shop_id = ${shop.id}::uuid
            AND  key IN (
              'price_bw_per_page','price_color_per_page','paused',
              'shop_upi_id','enable_gateway','enable_upi','enable_pay_on_desk'
            )
        `,
        appPool<{
          id: string; sortOrder: number; fromPage: number; toPage: number | null;
          sides: string; colour: string; pricePerPage: string;
        }[]>`
          SELECT id, sort_order, from_page, to_page, sides, colour, price_per_page
          FROM shop_pricing_rules
          WHERE shop_id = ${shop.id}::uuid
          ORDER BY sort_order ASC
        `,
      ]);

      const settings: Record<string, string> = {};
      for (const r of rows) settings[r.key] = r.value;

      reply.header('Cache-Control', 'public, max-age=5, stale-while-revalidate=15');

      return {
        shopId:          shop.id,
        shopName:        shop.name,
        shopSlug:        shop.slug,
        shopCode:        shop.code,
        upiId:           settings['shop_upi_id']       ?? '',
        enableGateway:   settings['enable_gateway']    === 'true',
        enableUpi:       settings['enable_upi']        === 'true',
        enablePayOnDesk: settings['enable_pay_on_desk'] === 'true',
        paused:          settings['paused']             === 'true',
        priceBw:         parseFloat(settings['price_bw_per_page']    ?? '1'),
        priceColor:      parseFloat(settings['price_color_per_page'] ?? '5'),
        pricingRules:    rules.map(r => ({
          fromPage:     Number(r.fromPage),
          toPage:       r.toPage !== null && r.toPage !== undefined ? Number(r.toPage) : null,
          sides:        r.sides,
          colour:       r.colour,
          pricePerPage: Number(r.pricePerPage),
        })),
      };
    }
  );
}
