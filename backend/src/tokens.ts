/**
 * tokens.ts — 4-digit + uppercase-letter token, unique per shop per day.
 * Format: 1000–9999 + A–Z  e.g. "2381A"
 * Resets each calendar day; regenerates on collision (up to 100 attempts).
 */

import { randomInt }   from 'node:crypto';
import postgres      from 'postgres';

export async function generateToken(
  sql:    postgres.TransactionSql,
  shopId: string,
): Promise<string> {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const rows = await sql<{ token: string }[]>`
    SELECT token FROM orders
    WHERE  shop_id    = ${shopId}
      AND  created_at >= ${today}
      AND  token IS NOT NULL
      AND  status NOT IN ('CANCELLED', 'EXPIRED')
  `;

  const existingTokens = new Set(rows.map(r => r.token));

  let token = '';
  for (let attempt = 0; attempt < 100; attempt++) {
    const num    = randomInt(1000, 10000);                       // 1000–9999
    const letter = String.fromCharCode(65 + randomInt(0, 26));  // A–Z
    token = `${num}${letter}`;
    if (!existingTokens.has(token)) return token;
  }

  throw new Error('Token collision: unable to generate a unique token after 100 attempts');
}
