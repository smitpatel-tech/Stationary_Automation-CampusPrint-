/**
 * routes/authRoutes.ts
 *
 * POST /api/auth/google       — verify Google ID token, upsert user, create session cookie
 * POST /api/auth/logout       — clear session cookie + delete session row
 * GET  /api/auth/me           — current user info + memberships
 * POST /api/auth/profile      — complete/update profile (name + phone)
 */

import type { FastifyInstance } from 'fastify';
import { randomBytes }         from 'node:crypto';
import { appPool, withUser }   from '../db.js';
import {
  sessionGuard,
  verifyGoogleToken,
  sha256,
  SESSION_COOKIE,
  type AuthedUser,
} from '../middleware.js';
import { config } from '../config.js';

const SESSION_TTL_MS  = 7 * 24 * 60 * 60 * 1000; // 7 days
const COOKIE_MAX_AGE  = 7 * 24 * 60 * 60;          // seconds

// ── Cookie helpers ────────────────────────────────────────────────────────────

function setCookie(reply: import('fastify').FastifyReply, rawToken: string): void {
  reply.setCookie(SESSION_COOKIE, rawToken, {
    httpOnly: true,
    secure:   config.isProd,
    sameSite: 'lax',
    path:     '/',
    maxAge:   COOKIE_MAX_AGE,
  });
}

function clearCookie(reply: import('fastify').FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

// ── Route registration ────────────────────────────────────────────────────────

export async function authRoutes(app: FastifyInstance): Promise<void> {

  // POST /api/auth/google ─────────────────────────────────────────────────────
  app.post<{ Body: { idToken: string } }>(
    '/api/auth/google',
    async (request, reply) => {
      const { idToken } = request.body ?? {};
      if (!idToken) return reply.code(400).send({ error: 'idToken is required' });

      try {
        const { sub, email, name } = await verifyGoogleToken(idToken);

        // auth_upsert_user() is SECURITY DEFINER — creates or updates users row.
        const [user] = await appPool<AuthedUser[]>`
          SELECT * FROM auth_upsert_user(${sub}, ${email}, ${name})
        `;

        // Claim any pending invites for this email (converts to shop_members rows).
        await appPool`SELECT auth_claim_invites(${user.id}::uuid, ${email})`;

        // Generate a random 32-byte session token; store only its SHA-256 hash.
        const rawToken  = randomBytes(32).toString('hex');
        const tokenHash = sha256(rawToken);
        const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

        await appPool`
          INSERT INTO sessions (user_id, token_hash, expires_at)
          VALUES (${user.id}::uuid, ${tokenHash}, ${expiresAt})
        `;

        // Return memberships so the frontend can redirect correctly.
        const memberships = await withUser(user.id, async (sql) => {
          return sql<{
            shopId: string; slug: string; shopSlug: string; shopCode: string; name: string; shopName: string; role: string;
          }[]>`
            SELECT m.shop_id AS "shopId", s.slug, s.slug AS "shopSlug", s.code AS "shopCode", s.name, s.name AS "shopName", m.role
            FROM   shop_members m
            JOIN   shops        s ON s.id = m.shop_id
            WHERE  m.user_id = ${user.id}::uuid
          `;
        });

        // Set HttpOnly cookie — primary session mechanism.
        // Also return the token in the response body for API clients / mobile.
        setCookie(reply, rawToken);

        const isSuperAdmin = config.superAdminEmailSet.has(user.email.toLowerCase());
        let isComplete = Boolean(user.profileComplete ?? user.profile_complete);
        if (isSuperAdmin && !isComplete) {
          await withUser(user.id, async (sql) => {
            await sql`UPDATE users SET profile_complete = true WHERE id = ${user.id}::uuid`;
          });
          isComplete = true;
        }

        let defaultShop: { id: string; slug: string; code: string; name: string } | null = null;
        const dsId = user.default_shop_id ?? user.defaultShopId;
        if (dsId) {
          const [ds] = await appPool<[{ id: string; slug: string; code: string; name: string }?]>`
            SELECT id, slug, code, name FROM shops WHERE id = ${dsId}::uuid AND status = 'active'
          `;
          if (ds) defaultShop = ds;
        }

        const normalizedUser = {
          ...user,
          profileComplete:  isComplete,
          profile_complete: isComplete,
        };

        return reply.send({
          token:           rawToken,   // for API clients that can't use cookies
          user:            normalizedUser,
          defaultShop,
          profileComplete: isComplete,
          profile_complete: isComplete,
          isSuperAdmin,
          memberships,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Google auth failed';
        return reply.code(401).send({ error: msg });
      }
    }
  );

  // POST /api/auth/logout ─────────────────────────────────────────────────────
  app.post(
    '/api/auth/logout',
    { preHandler: [sessionGuard] },
    async (request, reply) => {
      const user  = request.user!;

      // Delete all sessions for this user (or just the current token if preferred).
      // For now, delete by user_id so all devices are logged out on explicit logout.
      // We don't store the raw token server-side, only the hash — so find the cookie/header.
      const cookieToken = (request.cookies as Record<string, string>)?.[SESSION_COOKIE];
      const headerAuth  = (request.headers.authorization ?? '') as string;
      const headerToken = headerAuth.startsWith('Bearer ') ? headerAuth.slice(7).trim() : '';
      const rawToken    = cookieToken || headerToken;

      if (rawToken) {
        const tokenHash = sha256(rawToken);
        await appPool`DELETE FROM sessions WHERE token_hash = ${tokenHash}`;
      } else {
        // Fallback: delete all sessions for the user
        await appPool`DELETE FROM sessions WHERE user_id = ${user.id}::uuid`;
      }

      clearCookie(reply);
      return { ok: true };
    }
  );

  // GET /api/auth/me ──────────────────────────────────────────────────────────
  app.get(
    '/api/auth/me',
    { preHandler: [sessionGuard] },
    async (request) => {
      const user = request.user!;

      const memberships = await withUser(user.id, async (sql) => {
        return sql<{
          shopId: string; slug: string; shopSlug: string; shopCode: string; name: string; shopName: string; role: string;
        }[]>`
          SELECT m.shop_id AS "shopId", s.slug, s.slug AS "shopSlug", s.code AS "shopCode", s.name, s.name AS "shopName", m.role
          FROM   shop_members m
          JOIN   shops        s ON s.id = m.shop_id
          WHERE  m.user_id = ${user.id}::uuid
        `;
      });

      const isSuperAdmin = config.superAdminEmailSet.has(user.email.toLowerCase());
      const isComplete = Boolean(user.profileComplete ?? user.profile_complete) || isSuperAdmin;
      const normalizedUser = {
        ...user,
        profileComplete:  isComplete,
        profile_complete: isComplete,
      };

      let defaultShop: { id: string; slug: string; code: string; name: string } | null = null;
      const dsId = user.default_shop_id ?? user.defaultShopId;
      if (dsId) {
        const [ds] = await appPool<[{ id: string; slug: string; code: string; name: string }?]>`
          SELECT id, slug, code, name FROM shops WHERE id = ${dsId}::uuid AND status = 'active'
        `;
        if (ds) defaultShop = ds;
      }

      return {
        user: normalizedUser,
        defaultShop,
        profileComplete: isComplete,
        profile_complete: isComplete,
        isSuperAdmin,
        memberships,
      };
    }
  );

  // POST /api/students/default-shop ───────────────────────────────────────────
  // Sets or clears the student's default print shop preference in DB.
  app.post<{ Body: { shopSlug?: string; clear?: boolean } }>(
    '/api/students/default-shop',
    { preHandler: [sessionGuard] },
    async (request, reply) => {
      const user = request.user!;
      const { shopSlug, clear } = request.body ?? {};

      let targetShopId: string | null = null;
      let shopInfo: { id: string; slug: string; code: string; name: string } | null = null;

      if (!clear && shopSlug?.trim()) {
        const identifier = shopSlug.trim();
        const [found] = await appPool<[{ id: string; slug: string; code: string; name: string }?]>`
          SELECT id, slug, code, name FROM shops
          WHERE (lower(slug) = lower(${identifier}) OR code = ${identifier})
            AND status = 'active'
        `;
        if (!found) return reply.code(404).send({ error: 'Shop not found' });
        targetShopId = found.id;
        shopInfo = found;
      }

      await withUser(user.id, async (sql) => {
        if (targetShopId) {
          await sql`
            UPDATE users
            SET default_shop_id = ${targetShopId}::uuid
            WHERE id = ${user.id}::uuid
          `;
        } else {
          await sql`
            UPDATE users
            SET default_shop_id = NULL
            WHERE id = ${user.id}::uuid
          `;
        }
      });

      return { ok: true, defaultShop: shopInfo };
    }
  );

  // POST /api/auth/profile ────────────────────────────────────────────────────
  app.post<{ Body: { name?: string; phone: string } }>(
    '/api/auth/profile',
    { preHandler: [sessionGuard] },
    async (request, reply) => {
      const { name, phone } = request.body ?? {};
      if (!phone?.trim()) return reply.code(400).send({ error: 'Phone number is required' });

      const user = request.user!;

      // Must use withUser() so app.user_id is set in the transaction — otherwise
      // the RLS policy (id = app_user_id()) blocks the UPDATE and returns 0 rows.
      const updated = await withUser(user.id, async (sql) => {
        const [row] = await sql<AuthedUser[]>`
          UPDATE users
          SET phone            = ${phone.trim()},
              name             = COALESCE(NULLIF(${name?.trim() ?? ''}, ''), name),
              profile_complete = true
          WHERE id = ${user.id}::uuid
          RETURNING *
        `;
        return row ?? null;
      });

      if (!updated) return reply.code(500).send({ error: 'Profile update failed' });
      const isComplete = Boolean(updated.profileComplete ?? updated.profile_complete);
      const normalized = {
        ...updated,
        profileComplete:  isComplete,
        profile_complete: isComplete,
      };
      return { user: normalized, student: normalized };
    }
  );

  // ── Legacy route aliases (keep old paths alive until frontend is updated) ───
  // POST /api/students/profile → same handler as /api/auth/profile
  app.post<{ Body: { name?: string; phone: string } }>(
    '/api/students/profile',
    { preHandler: [sessionGuard] },
    async (request, reply) => {
      const { name, phone } = request.body ?? {};
      if (!phone?.trim()) return reply.code(400).send({ error: 'Phone number is required' });

      const user = request.user!;

      // Must use withUser() so app.user_id is set — same RLS requirement as above.
      const updated = await withUser(user.id, async (sql) => {
        const [row] = await sql<AuthedUser[]>`
          UPDATE users
          SET phone            = ${phone.trim()},
              name             = COALESCE(NULLIF(${name?.trim() ?? ''}, ''), name),
              profile_complete = true
          WHERE id = ${user.id}::uuid
          RETURNING *
        `;
        return row ?? null;
      });

      if (!updated) return reply.code(500).send({ error: 'Profile update failed' });
      const isComplete = Boolean(updated.profileComplete ?? updated.profile_complete);
      const normalized = {
        ...updated,
        profileComplete:  isComplete,
        profile_complete: isComplete,
      };
      return { user: normalized, student: normalized };
    }
  );

  // GET /api/students/me → alias
  app.get(
    '/api/students/me',
    { preHandler: [sessionGuard] },
    async (request) => {
      const u = request.user!;
      const isSuperAdmin = config.superAdminEmailSet.has(u.email.toLowerCase());
      const isComplete = Boolean(u.profileComplete ?? u.profile_complete) || isSuperAdmin;
      const normalized = {
        ...u,
        profileComplete:  isComplete,
        profile_complete: isComplete,
      };
      return { user: normalized, student: normalized, isSuperAdmin };
    }
  );
}
