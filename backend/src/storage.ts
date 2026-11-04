/**
 * storage.ts — File storage abstraction.
 *
 * The Storage interface decouples upload/download from the filesystem so a
 * future implementation can swap in S3 / R2 / Cloudflare without touching
 * any route code.
 *
 * Key format (relative, not absolute):
 *   shops/<shopId>/<orderId>/<fileId>-original.<ext>   (raw upload)
 *   shops/<shopId>/<orderId>/<fileId>.pdf               (print-ready PDF)
 *
 * The LocalDiskStorage implementation resolves keys relative to UPLOADS_DIR.
 * UPLOADS_DIR comes from config.uploadsDir (defaults to 'uploads/', relative
 * to cwd).
 */

import { readFile, writeFile, unlink, mkdir, access } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

// ── Interface ─────────────────────────────────────────────────────────────────

export interface Storage {
  /** Write bytes under the given key. Creates parent directories as needed. */
  put(key: string, data: Buffer): Promise<void>;

  /** Read the bytes stored under key. Throws if key does not exist. */
  get(key: string): Promise<Buffer>;

  /**
   * Returns a Node.js Readable suitable for streaming to an HTTP reply.
   * For LocalDiskStorage this returns a fs.ReadStream.
   */
  stream(key: string): Promise<import('node:stream').Readable>;

  /** Delete the file stored under key. No-op if key does not exist. */
  delete(key: string): Promise<void>;

  /** Returns true if the key exists on storage. */
  exists(key: string): Promise<boolean>;

  /** Returns the resolved absolute path (local disk only; throws for remote). */
  resolve(key: string): string;
}

// ── Local disk implementation ─────────────────────────────────────────────────

export class LocalDiskStorage implements Storage {
  private root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  resolve(key: string): string {
    // Prevent path traversal: strip leading slashes and reject '..'
    const safe = key.replace(/\\/g, '/').replace(/^\/+/, '');
    if (safe.includes('..')) throw new Error(`Storage key contains '..': ${key}`);
    return path.join(this.root, safe);
  }

  async put(key: string, data: Buffer): Promise<void> {
    const abs = this.resolve(key);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, data);
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.resolve(key));
  }

  async stream(key: string): Promise<import('node:stream').Readable> {
    const { createReadStream } = await import('node:fs');
    return createReadStream(this.resolve(key));
  }

  async delete(key: string): Promise<void> {
    try {
      await unlink(this.resolve(key));
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      await access(this.resolve(key));
      return true;
    } catch {
      return false;
    }
  }
}

// ── Singleton ─────────────────────────────────────────────────────────────────

export const storage: Storage = new LocalDiskStorage(config.uploadsDir);
