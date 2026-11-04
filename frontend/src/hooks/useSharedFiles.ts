/**
 * useSharedFiles.ts
 *
 * Retrieves files that were stored by the service worker's share target handler.
 * The SW serialises each File as base64 JSON and saves it under 'pending-files'
 * in the 'campusprint-share-v1' Cache entry.
 *
 * This function is "consume once": it deletes the cache entry after reading so
 * the files aren't offered again on the next page visit.
 */

const SHARE_CACHE  = 'campusprint-share-v1';
const PENDING_KEY  = '/pending-files';

interface SerialisedFile {
  name: string;
  type: string;
  size: number;
  data: string; // base64
}

function base64ToFile(b64: string, name: string, type: string): File {
  const binary = atob(b64);
  const bytes  = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], name, { type });
}

/**
 * Returns File objects if the service worker stored shared files, or null if
 * there's nothing pending (or if the Cache API is unavailable).
 *
 * Clears the pending entry after reading so it's consumed exactly once.
 */
export async function getSharedFiles(): Promise<File[] | null> {
  if (!('caches' in window)) return null;

  try {
    const cache    = await caches.open(SHARE_CACHE);
    const response = await cache.match(PENDING_KEY);
    if (!response) return null;

    const items: SerialisedFile[] = await response.json();
    await cache.delete(PENDING_KEY); // consume once

    if (!Array.isArray(items) || items.length === 0) return null;

    return items.map(f => base64ToFile(f.data, f.name, f.type));
  } catch (err) {
    console.error('getSharedFiles error:', err);
    throw err;
  }
}
