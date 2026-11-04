/**
 * pricing.ts — Price calculation and wait-time estimation.
 *
 * All functions are async and take a postgres.Sql transaction reference.
 * Rates come from shop_pricing_rules (tiered / custom rules) with fallback
 * to flat rates in shop_settings (price_bw_per_page, price_color_per_page).
 *
 * Wait estimate: count orders ahead in queue × 3 minutes (rough heuristic).
 */

import type postgres from 'postgres';

export interface FileBreakdown {
  filename:     string;
  pages:        number;
  color:        'bw' | 'color';
  duplex:       'single' | 'double';
  sides:        'single' | 'double';
  copies:       number;
  ratePerPage:  number;
  lineTotal:    number;
  matchedRule?: string | null;
}

export interface PriceQuote {
  files:      FileBreakdown[];
  totalPages: number;
  totalPrice: number;
  currency:   string;
}

interface RawFile {
  filename:  string;
  pageCount: number;  // camelCase from postgres.js transform
  color:     string;
  duplex:    string;
  copies:    number;
}

interface RawSetting {
  value: string;
}

interface RawRule {
  fromPage:     number;
  toPage:       number | null;
  sides:        string;
  colour:       string;
  pricePerPage: string | number;
}

export async function calculatePrice(
  sql:     postgres.TransactionSql,
  orderId: string,
  shopId:  string,
): Promise<PriceQuote> {
  // 1. Load default rates from shop_settings
  const [bwRow, colorRow] = await Promise.all([
    sql<RawSetting[]>`
      SELECT value FROM shop_settings
      WHERE shop_id = ${shopId}::uuid AND key = 'price_bw_per_page'
    `,
    sql<RawSetting[]>`
      SELECT value FROM shop_settings
      WHERE shop_id = ${shopId}::uuid AND key = 'price_color_per_page'
    `,
  ]);

  const bwRate    = parseFloat(bwRow[0]?.value    ?? '1.00');
  const colorRate = parseFloat(colorRow[0]?.value ?? '5.00');

  // 2. Load custom pricing rules ordered by sort_order
  const rules = await sql<RawRule[]>`
    SELECT from_page, to_page, sides, colour, price_per_page
    FROM shop_pricing_rules
    WHERE shop_id = ${shopId}::uuid
    ORDER BY sort_order ASC
  `;

  // 3. Load order files
  const rawFiles = await sql<RawFile[]>`
    SELECT filename, page_count, color, duplex, copies
    FROM   order_files
    WHERE  order_id = ${orderId}::uuid
  `;

  let totalPages = 0;
  let totalPrice = 0;

  const files: FileBreakdown[] = rawFiles.map(f => {
    const pages     = f.pageCount * f.copies;
    const fileColor = (f.color === 'color' ? 'color' : 'bw') as 'bw' | 'color';
    const fileSides = (f.duplex === 'double' ? 'double' : 'single') as 'single' | 'double';

    // Calculate total pages of this exact category across the whole order
    const categoryPages = rawFiles
      .filter(x =>
        (x.color === 'color' ? 'color' : 'bw') === fileColor &&
        (x.duplex === 'double' ? 'double' : 'single') === fileSides
      )
      .reduce((sum, x) => sum + x.pageCount * x.copies, 0);

    // Effective pages used for tier bracket matching (volume discounts apply to full order volume)
    const effectivePages = Math.max(pages, categoryPages);

    // Match first applicable rule
    let matchedRule: RawRule | null = null;
    for (const r of rules) {
      if (r.colour !== 'any' && r.colour !== fileColor) continue;
      if (r.sides !== 'any' && r.sides !== fileSides) continue;

      const from = Number(r.fromPage ?? 1);
      const to   = r.toPage !== null && r.toPage !== undefined ? Number(r.toPage) : Infinity;

      if (effectivePages >= from && effectivePages <= to) {
        matchedRule = r;
        break; // First matching rule wins
      }
    }

    const rate = matchedRule
      ? parseFloat(String(matchedRule.pricePerPage))
      : (fileColor === 'color' ? colorRate : bwRate);

    const lineTotal = pages * rate;
    totalPages += pages;
    totalPrice += lineTotal;

    const matchedRuleDesc = matchedRule
      ? `${matchedRule.colour !== 'any' ? matchedRule.colour : ''} ${matchedRule.sides !== 'any' ? matchedRule.sides : ''} (pgs ${matchedRule.fromPage}-${matchedRule.toPage ?? '∞'})`.trim()
      : null;

    return {
      filename:    f.filename,
      pages,
      color:       fileColor,
      duplex:      fileSides,
      sides:       fileSides,
      copies:      f.copies,
      ratePerPage: rate,
      lineTotal:   Math.round(lineTotal * 100) / 100,
      matchedRule: matchedRuleDesc,
    };
  });

  return {
    files,
    totalPages,
    totalPrice: Math.round(totalPrice * 100) / 100,
    currency:   '₹',
  };
}

export async function estimateWait(
  sql:     postgres.TransactionSql,
  orderId: string,
): Promise<number> {
  const [order] = await sql<[{ createdAt: Date }?]>`
    SELECT created_at FROM orders WHERE id = ${orderId}::uuid
  `;
  if (!order) return 1;

  const [ahead] = await sql<[{ c: number }]>`
    SELECT COUNT(*) AS c FROM orders
    WHERE status IN ('QUEUED', 'PRINTING')
      AND id != ${orderId}::uuid
      AND created_at <= ${order.createdAt}
  `;

  return Math.max(1, (ahead?.c ?? 0) * 3); // ~3 min per order ahead
}
