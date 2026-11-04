/* ============================================================
   CampusPrint Service Worker  —  Stage 5
   Responsibilities:
     1. Share Target  — intercepts POST /share, serialises files to
        Cache API, redirects to the app root so HomeScreen can pick
        them up on mount.
     2. Push Notifications — shows a system notification when the
        backend calls sendPushToStudent() and routes the tap back
        to the correct /status/:orderId screen.
   ============================================================ */

const SHARE_CACHE   = 'campusprint-share-v1';
const FONTS_CACHE   = 'campusprint-fonts-v1';
const PENDING_KEY   = '/pending-files';

// ── Lifecycle ────────────────────────────────────────────────────────────────
self.addEventListener('install',  () => self.skipWaiting());
self.addEventListener('activate', e  => e.waitUntil(self.clients.claim()));

// ── Fetch Handler ────────────────────────────────────────────────────────────
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // 1. Share Target (POST /share)
  if (url.pathname === '/share' && event.request.method === 'POST') {
    event.respondWith(handleShareTarget(event.request));
    return;
  }

  // 2. Offline Font Caching (Google Fonts CSS & Webfonts)
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(
      caches.open(FONTS_CACHE).then(cache =>
        cache.match(event.request).then(cached => {
          if (cached) return cached;
          return fetch(event.request).then(response => {
            if (response && response.status === 200) {
              cache.put(event.request, response.clone());
            }
            return response;
          }).catch(() => cached);
        })
      )
    );
    return;
  }

  // All other requests: fall through to network
});

async function handleShareTarget(request) {
  try {
    const formData = await request.formData();
    const files = [];

    for (const [, value] of formData.entries()) {
      // A real File/Blob object — Chrome successfully read the bytes
      if (typeof value === 'object' && value !== null && typeof value.arrayBuffer === 'function') {
        files.push(value);
      }
    }

    if (files.length > 0) {
      // ✅ Happy path: Chrome handed us actual file bytes — serialise to cache
      const serialised = await Promise.all(
        files.map(async (file, i) => ({
          name: file.name || `shared-file-${i}`,
          type: file.type || 'application/octet-stream',
          size: file.size || 0,
          data: await fileToBase64(file),
        }))
      );

      const cache = await caches.open(SHARE_CACHE);
      await cache.put(
        PENDING_KEY,
        new Response(JSON.stringify(serialised), {
          headers: { 'Content-Type': 'application/json' },
        })
      );

      // Redirect to home — HomeScreen will pick up the cached files
      return Response.redirect(new URL('/home?incoming=share', self.location.origin).href, 303);
    }

    // ⚠️  No file bytes — Android passed a content:// URI that Chrome can't read
    // (common for WhatsApp, some file managers). Fall back: open native file picker.
    return Response.redirect(new URL('/home?open_picker=1', self.location.origin).href, 303);

  } catch (err) {
    console.error('[sw] Share target error:', err);
    // On any unexpected error also fall back to the file picker
    return Response.redirect(new URL('/home?open_picker=1', self.location.origin).href, 303);
  }
}

/** Convert a File/Blob to URL-safe base64 without hitting stack limits. */
async function fileToBase64(file) {
  const ab  = await file.arrayBuffer();
  const u8  = new Uint8Array(ab);
  let   bin = '';
  const CHK = 8192;
  for (let i = 0; i < u8.length; i += CHK) {
    bin += String.fromCharCode(...u8.subarray(i, Math.min(i + CHK, u8.length)));
  }
  return btoa(bin);
}

// ── Push Notifications ────────────────────────────────────────────────────────
self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch {}

  const title   = data.title ?? 'CampusPrint';
  const options = {
    body:    data.body    ?? 'Your prints are ready for pickup!',
    icon:    '/icon.svg',
    badge:   '/icon.svg',
    tag:     data.tag     ?? 'campusprint',
    data:    data,
    vibrate: [200, 100, 200],
    actions: [{ action: 'view', title: '📋 View order' }],
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();

  const orderId = event.notification.data?.orderId;
  const url     = orderId ? `/status/${orderId}` : '/orders';

  event.waitUntil(
    clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(wins => {
        // Focus an existing tab if the app is already open
        for (const win of wins) {
          if (new URL(win.url).origin === self.location.origin) {
            win.focus();
            return win.navigate(url);
          }
        }
        return clients.openWindow(url);
      })
  );
});
