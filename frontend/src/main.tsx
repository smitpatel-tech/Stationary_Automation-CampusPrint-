import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { ShopProvider } from './context/ShopContext';
import App from './App';
import './index.css';

// ── Capture ?shop=<slug> from QR code scans ───────────────────────────────────
// When a student scans a shop QR code the URL contains ?shop=<slug>.
// We store it immediately (before React renders) so the student is pre-bound
// to that shop even before they log in.
(function captureShopParam() {
  const params = new URLSearchParams(window.location.search);
  const shopSlug = params.get('shop');
  if (shopSlug && shopSlug.trim()) {
    localStorage.setItem('campusprint_student_shop', shopSlug.trim().toLowerCase());
    // Strip the param from the URL without reloading
    params.delete('shop');
    const newSearch = params.toString();
    const newUrl = window.location.pathname + (newSearch ? '?' + newSearch : '') + window.location.hash;
    window.history.replaceState({}, '', newUrl);
  }
})();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <ShopProvider>
          <App />
        </ShopProvider>
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>
);

// ── Service Worker registration ───────────────────────────────────────────────
// Must run AFTER the app is mounted so Vite's HMR websocket isn't intercepted.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then(reg => {
        console.log('[sw] Registered, scope:', reg.scope);
      })
      .catch(err => {
        // Non-fatal: app works without SW; share target and push won't function
        console.warn('[sw] Registration failed:', err);
      });
  });
}

