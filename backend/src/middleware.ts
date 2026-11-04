/**
 * middleware.ts — Fastify preHandler hooks.
 *
 * sessionGuard      — validates session cookie (SHA-256 hash lookup via
 *                     auth_find_session SECURITY DEFINER function).
 *                     Attaches request.user.
 *
 * shopGuard(minRole) — factory that returns a preHandler which:
 *                     1. Runs sessionGuard first.
 *                     2. Looks up :slug in shop_members for the session user.
 *                     3. Attaches request.shopId and request.shopRole.
 *                     Returns 404 (not 403) to avoid shop enumeration.
 *
 * agentGuard        — validates Authorization: Bearer <rawKey> header
 *                     (SHA-256 hash lookup via auth_agent SECURITY DEFINER).
 *                     Attaches request.agentId and request.agentShopId.
 *
 * verifyGoogleToken — wraps google-auth-library, requires email_verified=true.
 *
 * Removed:
 *   demoPinGuard    — no more demo pin
 *   managerGuard    — no more global manager password
 *   agentKeyGuard   — plaintext AGENT_KEY env var (was X-Agent-Key)
 */

import type { FastifyRequest, FastifyReply } from 'fastify';
import { createHash }    from 'node:crypto';
import { OAuth2Client }  from 'google-auth-library';
import { appPool, withShop } from './db.js';
import { config }        from './config.js';

const googleClient = new OAuth2Client(config.googleClientId);

// ── SHA-256 helper ────────────────────────────────────────────────────────────

export function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

// ── Type augmentation ─────────────────────────────────────────────────────────

export interface AuthedUser {
  id:                string;
  google_sub?:       string;
  googleSub?:        string;
  email:             string;
  name:              string;
  phone:             string | null;
  default_shop_id?:  string | null;
  defaultShopId?:    string | null;
  profile_complete?: boolean;
  profileComplete?:  boolean;
  created_at?:       Date;
  createdAt?:        Date;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?:             AuthedUser;
    sessionTokenHash?: string;
    shopId?:           string;       // set by shopGuard
    shopRole?:         string;       // 'owner' | 'staff'
    agentId?:          string;
    agentShopId?:      string;
  }
}

// ── Session cookie name ───────────────────────────────────────────────────────

export const SESSION_COOKIE = 'session';

// ── Session guard ─────────────────────────────────────────────────────────────

/**
 * Validates the 'session' HttpOnly cookie. Looks up SHA-256 hash via
 * auth_find_session() (SECURITY DEFINER — bypasses RLS for this narrow lookup).
 * On success, attaches the full users row to request.user.
 *
 * Also accepts Authorization: Bearer <token> as a fallback (for API clients
 * that cannot set cookies, e.g. the smoke test's direct HTTP calls).
 */
export async function sessionGuard(
  request: FastifyRequest,
  reply:   FastifyReply,
): Promise<void> {
  // Prefer cookie; fallback to Authorization header (API clients / tests).
  const cookieToken = (request.cookies as Record<string, string>)?.[SESSION_COOKIE];
  const headerAuth  = (request.headers.authorization ?? '') as string;
  const headerToken = headerAuth.startsWith('Bearer ') ? headerAuth.slice(7).trim() : '';
  const token       = cookieToken || headerToken;

  if (!token) {
    await reply.code(401).send({ error: 'Not authenticated' });
    return;
  }

  const hash = sha256(token);

  // Two-step lookup:
  // 1. auth_find_session() is SECURITY DEFINER — resolves user_id without needing app.user_id GUC.
  // 2. We then set app.user_id so the RLS policy on `users` (id = app_user_id()) passes.
  //    Both happen in one transaction so the GUC is scoped to that connection.
  const [row] = await appPool.begin<AuthedUser[]>(async (sql) => {
    const [sessionRow] = await sql<{ userId: string }[]>`
      SELECT auth_find_session(${hash}) AS "userId"
    `;
    if (!sessionRow?.userId) return [];
    await sql`SELECT set_config('app.user_id', ${sessionRow.userId}, true)`;
    return sql<AuthedUser[]>`SELECT * FROM users WHERE id = ${sessionRow.userId}::uuid`;
  });

  if (!row) {
    await reply.code(401).send({ error: 'Invalid or expired session' });
    return;
  }

  request.user = row;
  request.sessionTokenHash = hash;
}

// ── Shop guard factory ────────────────────────────────────────────────────────

type ShopRole = 'staff' | 'owner';

/**
 * Returns a preHandler that:
 *   1. Validates the session (same as sessionGuard).
 *   2. Resolves the shop from the :slug URL param via shop_members.
 *   3. Checks that the user's role satisfies minRole ('staff' < 'owner').
 *   4. Attaches request.shopId and request.shopRole.
 *
 * Returns 404 for non-members or unknown slugs to avoid shop enumeration.
 */
export function shopGuard(minRole: ShopRole = 'staff') {
  return async function shopGuardHandler(
    request: FastifyRequest,
    reply:   FastifyReply,
  ): Promise<void> {
    // Step 1: session
    await sessionGuard(request, reply);
    if (reply.sent) return; // sessionGuard already replied with 401

    const user = request.user!;
    const slug = (request.params as Record<string, string>).slug;

    if (!slug) {
      await reply.code(400).send({ error: 'Missing :slug param' });
      return;
    }

    // Super-admins can access any active shop's dashboard as owner
    const isSuperAdmin = config.superAdminEmailSet.has(user.email.toLowerCase());
    if (isSuperAdmin) {
      const [shopRow] = await appPool<{ id: string }[]>`
        SELECT id FROM shops
        WHERE (slug = ${slug} OR code = ${slug}) AND status = 'active'
      `;
      if (!shopRow) {
        await reply.code(404).send({ error: 'Shop not found' });
        return;
      }
      request.shopId   = shopRow.id;
      request.shopRole = 'owner';
      return;
    }

    // Step 2: membership lookup — set app.user_id so the members_self RLS policy
    // (user_id = app_user_id()) can pass. Done in a transaction so set_config is
    // LOCAL (scoped to this connection/transaction only).
    const [row] = await appPool.begin<{ shopId: string; role: string; maxDevices: number }[]>(async (sql) => {
      await sql`SELECT set_config('app.user_id', ${user.id}, true)`;
      return sql<{ shopId: string; role: string; maxDevices: number }[]>`
        SELECT m.shop_id AS "shopId", m.role, s.max_devices AS "maxDevices"
        FROM   shop_members m
        JOIN   shops        s ON s.id = m.shop_id
        WHERE  (s.slug = ${slug} OR s.code = ${slug})
          AND  m.user_id = ${user.id}::uuid
          AND  s.status  = 'active'
      `;
    });

    if (!row) {
      await reply.code(404).send({ error: 'Shop not found or access denied' });
      return;
    }

    // Step 3: role check
    if (minRole === 'owner' && row.role !== 'owner') {
      await reply.code(403).send({ error: 'Owner role required' });
      return;
    }

    // Step 4: Device Limit Enforcement (FIFO)
    // Only enforced for shop manager web sessions (super-admin bypasses via isSuperAdmin check above).
    const tokenHash = request.sessionTokenHash;
    if (tokenHash) {
      await withShop(row.shopId, async (sql) => {
        const [existing] = await sql<[{ id: string }?]>`
          SELECT id FROM shop_manager_sessions
          WHERE shop_id = ${row.shopId}::uuid AND token_hash = ${tokenHash}
        `;

        if (existing) {
          await sql`
            UPDATE shop_manager_sessions
            SET last_seen_at = now()
            WHERE id = ${existing.id}::uuid
          `;
        } else {
          // Prune stale sessions where expiry has passed
          await sql`
            DELETE FROM shop_manager_sessions sms
            WHERE sms.shop_id = ${row.shopId}::uuid
              AND NOT EXISTS (
                SELECT 1 FROM sessions s
                WHERE s.token_hash = sms.token_hash AND s.expires_at > now()
              )
          `;

          // Fetch active sessions ordered by created_at ASC (oldest first)
          const activeSessions = await sql<{ tokenHash: string }[]>`
            SELECT token_hash AS "tokenHash"
            FROM shop_manager_sessions
            WHERE shop_id = ${row.shopId}::uuid
            ORDER BY created_at ASC
          `;

          const maxDevices = Number(row.maxDevices ?? 3);
          if (activeSessions.length >= maxDevices) {
            // FIFO: evict oldest session(s)
            const evictCount = activeSessions.length - maxDevices + 1;
            const toEvict = activeSessions.slice(0, evictCount).map(a => a.tokenHash);

            await sql`
              DELETE FROM sessions
              WHERE token_hash = ANY(${toEvict})
            `;
          }

          // Register this session for the shop
          await sql`
            INSERT INTO shop_manager_sessions (shop_id, user_id, token_hash)
            VALUES (${row.shopId}::uuid, ${user.id}::uuid, ${tokenHash})
            ON CONFLICT (shop_id, token_hash) DO UPDATE SET last_seen_at = now()
          `;
        }
      });
    }

    // Step 5: attach
    request.shopId   = row.shopId;
    request.shopRole = row.role;
  };
}

// ── Agent guard ───────────────────────────────────────────────────────────────

/**
 * Validates Authorization: Bearer <rawKey> header.
 * Looks up SHA-256 hash via auth_agent() (SECURITY DEFINER).
 * On success, attaches agentId and agentShopId to request.
 */
export async function agentGuard(
  request: FastifyRequest,
  reply:   FastifyReply,
): Promise<void> {
  const auth    = (request.headers.authorization ?? '') as string;
  const rawKey  = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';

  if (!rawKey) {
    await reply.code(401).send({ error: 'Missing Authorization: Bearer <agentKey>' });
    return;
  }

  const hash = sha256(rawKey);

  // auth_agent() is SECURITY DEFINER — updates last_seen_at, returns (agent_id, shop_id).
  const [row] = await appPool<{ agentId: string; shopId: string }[]>`
    SELECT * FROM auth_agent(${hash})
  `;

  if (!row) {
    await reply.code(401).send({ error: 'Invalid or revoked agent key' });
    return;
  }

  request.agentId     = row.agentId;
  request.agentShopId = row.shopId;
}

// ── Google ID token verification ──────────────────────────────────────────────

export async function verifyGoogleToken(idToken: string): Promise<{
  sub:   string;
  email: string;
  name:  string;
}> {
  if (!config.googleClientId) {
    throw new Error('GOOGLE_CLIENT_ID is not configured on the server');
  }

  const ticket  = await googleClient.verifyIdToken({
    idToken,
    audience: config.googleClientId,
  });
  const payload = ticket.getPayload();

  if (!payload?.sub || !payload.email) {
    throw new Error('Google token payload is missing required fields');
  }

  // email_verified is mandatory — reject tokens for unverified Google accounts.
  if (!payload.email_verified) {
    throw new Error('Google account email is not verified');
  }

  return {
    sub:   payload.sub,
    email: payload.email.toLowerCase(),
    name:  payload.name ?? payload.email.split('@')[0] ?? 'User',
  };
}
