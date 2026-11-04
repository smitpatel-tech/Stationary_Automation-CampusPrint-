/**
 * config.ts — Central configuration with Zod validation.
 *
 * In production (NODE_ENV=production), startup FAILS if any required variable
 * is missing or malformed. In development the defaults are used where safe.
 *
 * Removed from the old config:
 *   DATABASE_PATH, DEMO_PIN, MANAGER_PASSWORD, AGENT_KEY, RAZORPAY_*
 *   (Razorpay keys are now per-shop in the DB, encrypted with SECRETS_MASTER_KEY)
 */

import { z } from 'zod';

const isProd = (process.env.NODE_ENV ?? 'development') === 'production';

// Helper: required in production, optional (with default) in development.
function required(defaultVal?: string) {
  if (isProd) return z.string().min(1);
  return defaultVal !== undefined ? z.string().default(defaultVal) : z.string().min(1);
}

const schema = z.object({
  // Runtime
  nodeEnv:  z.enum(['development', 'production', 'test']).default('development'),
  port:     z.coerce.number().int().min(1).max(65535).default(3001),

  // PostgreSQL — two pools, two roles
  databaseUrlApp:    required('postgres://cp_app:password@localhost:5432/campusprint'),
  databaseUrlWorker: required('postgres://cp_worker:password@localhost:5432/campusprint'),

  // AES-256-GCM master key for encrypting per-shop Razorpay secrets.
  // Must be 64 hex chars (32 bytes). Required in production.
  secretsMasterKey: required('0000000000000000000000000000000000000000000000000000000000000000'),

  // Google OAuth
  googleClientId: required(''),

  // Frontend URL (used in Razorpay callback URLs, CORS)
  frontendUrl: z.string().url().default('http://localhost:5173'),

  // File storage
  uploadsDir: z.string().default('uploads'),

  // Admin
  superAdminEmails: z.string().default(''),
});

function buildConfig() {
  const raw = {
    nodeEnv:           process.env.NODE_ENV,
    port:              process.env.PORT,
    databaseUrlApp:    process.env.DATABASE_URL_APP,
    databaseUrlWorker: process.env.DATABASE_URL_WORKER,
    secretsMasterKey:  process.env.SECRETS_MASTER_KEY,
    googleClientId:    process.env.GOOGLE_CLIENT_ID,
    frontendUrl:       process.env.FRONTEND_URL,
    uploadsDir:        process.env.UPLOADS_DIR,
    superAdminEmails:  process.env.SUPER_ADMIN_EMAILS,
  };

  const result = schema.safeParse(raw);

  if (!result.success) {
    console.error('❌ Configuration error — fix the following before starting:\n');
    for (const issue of result.error.issues) {
      console.error(`  ${issue.path.join('.')}: ${issue.message}`);
    }
    console.error('\nSee .env.example for the full list of required environment variables.\n');
    process.exit(1);
  }

  return {
    ...result.data,
    isDev:   result.data.nodeEnv !== 'production',
    isProd:  result.data.nodeEnv === 'production',
    superAdminEmailSet: new Set(
      result.data.superAdminEmails
        .split(',')
        .map(e => e.trim().toLowerCase())
        .filter(Boolean)
    ),
  };
}

export const config = buildConfig();
export type Config = typeof config;
