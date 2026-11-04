/**
 * ShopSelectScreen
 *
 * Two-step shop selection:
 *   Step 1 — Enter a 5-digit shop code OR scan the shop's QR code with camera
 *   Step 2 — See a confirmation card (name, code, prices, status) and tap "Print here →"
 *
 * Navigation state accepted (all optional):
 *   files    — File[] carried over from HomeScreen so the user lands at /confirm
 *              after selecting a shop without having to re-pick files.
 *   returnTo — Where to navigate after confirming ('/confirm' | '/home' | etc.)
 *              Defaults to '/home'.
 *   isChange — boolean; when true, titles say "Change print shop" instead of
 *              "Select your print shop".
 */
import { useState, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import type { Html5Qrcode } from 'html5-qrcode';
import { ArrowLeft, Store, Camera, CheckCircle2, PauseCircle, AlertTriangle } from 'lucide-react';
import { api } from '../api';
import { useShop } from '../context/ShopContext';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Banner } from '../components/ui/Banner';
import { LoadingScreen } from '../components/ui/LoadingScreen';

interface ShopInfo {
  shopId:     string;
  shopName:   string;
  shopSlug:   string;
  shopCode?:  string;
  paused:     boolean;
  priceBw:    number;
  priceColor: number;
  enableUpi:       boolean;
  enableGateway:   boolean;
  enablePayOnDesk: boolean;
}

interface LocationState {
  files?:    File[];
  returnTo?: string;
  isChange?: boolean;
}

function parseShopFromQr(text: string): string {
  try {
    const url = new URL(text);
    const shop = url.searchParams.get('shop');
    if (shop) return shop.trim();
  } catch {
    // not a full URL, treat as raw code/slug
  }
  return text.trim();
}

export default function ShopSelectScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const { studentShop, studentShopCode, setStudentShop } = useShop();

  const state    = (location.state ?? {}) as LocationState;
  const files    = state.files    ?? [];
  const returnTo = state.returnTo ?? '/home';
  const isChange = state.isChange ?? false;

  // Step 1 state
  const [slug, setSlug]           = useState('');
  const [loading, setLoading]     = useState(false);
  const [error, setError]         = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [cameraError, setCameraError] = useState('');

  // Step 2 state
  const [confirmed, setConfirmed] = useState<{ slug: string; info: ShopInfo } | null>(null);

  const qrInstanceRef = useRef<Html5Qrcode | null>(null);

  // Pre-fill slug/code when changing an existing shop
  useEffect(() => {
    if (isChange) {
      if (studentShopCode) setSlug(studentShopCode);
      else if (studentShop) setSlug(studentShop);
    }
  }, [isChange, studentShop, studentShopCode]);

  // Auto-focus input on step 1 when not scanning
  useEffect(() => {
    if (!confirmed && !isScanning) {
      document.getElementById('shop-slug-input')?.focus();
    }
  }, [confirmed, isScanning]);

  // ── Camera Scanner Effect (Lazy loaded on demand) ────────────────────────
  useEffect(() => {
    if (!isScanning) return;

    setCameraError('');
    let cancelled = false;
    let localScanner: Html5Qrcode | null = null;

    // Dynamically import html5-qrcode only when camera scanning is active
    import('html5-qrcode').then(({ Html5Qrcode: Html5ScannerClass }) => {
      if (cancelled) return;
      const qrRegionId = 'qr-camera-view';
      const scanner = new Html5ScannerClass(qrRegionId);
      localScanner = scanner;
      qrInstanceRef.current = scanner;

      scanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 220, height: 220 } },
        async (decodedText) => {
          // Scanned successfully!
          const parsedCode = parseShopFromQr(decodedText);
          try {
            await scanner.stop();
            scanner.clear();
          } catch { /* ignore */ }
          setIsScanning(false);
          verifyAndConfirm(parsedCode);
        },
        () => {
          // Ignored frame failures
        }
      ).catch(err => {
        if (cancelled) return;
        console.warn('Camera start error:', err);
        setCameraError('Could not access camera. Please allow camera permissions or enter the code manually.');
        setIsScanning(false);
      });
    }).catch(err => {
      if (cancelled) return;
      console.warn('Failed to load scanner module:', err);
      setCameraError('Could not load camera scanner. Please enter the code manually.');
      setIsScanning(false);
    });

    return () => {
      cancelled = true;
      if (localScanner && (localScanner as unknown as { isScanning?: boolean }).isScanning) {
        localScanner.stop().catch(() => {}).then(() => localScanner?.clear()).catch(() => {});
      }
    };
  }, [isScanning]);

  async function verifyAndConfirm(codeOrSlug: string) {
    const trimmed = codeOrSlug.trim();
    if (!trimmed) { setError('Please enter a shop code.'); return; }

    setLoading(true);
    setError('');
    try {
      const info = await api.get<ShopInfo>(`/api/s/${encodeURIComponent(trimmed)}/info`);
      setConfirmed({ slug: info.shopSlug || trimmed.toLowerCase(), info });
    } catch {
      setError(`Shop "${trimmed}" not found. Please check the code or try scanning again.`);
    } finally {
      setLoading(false);
    }
  }

  // ── Step 1: verify manual code ────────────────────────────────────────────
  async function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    await verifyAndConfirm(slug);
  }

  // ── Step 2: user confirms the shown shop ──────────────────────────────────
  function handleConfirm() {
    if (!confirmed) return;
    setStudentShop(confirmed.slug, confirmed.info.shopCode, confirmed.info.shopName);

    if (returnTo === '/confirm' && files.length > 0) {
      navigate('/confirm', { state: { files }, replace: true });
    } else {
      navigate(returnTo, { replace: true });
    }
  }

  // ── Back to step 1 ────────────────────────────────────────────────────────
  function handleNotThisShop() {
    setConfirmed(null);
    setSlug('');
    setError('');
  }

  // ── Back navigation ───────────────────────────────────────────────────────
  function handleBack() {
    if (isScanning) {
      if (qrInstanceRef.current?.isScanning) {
        qrInstanceRef.current.stop().catch(() => {}).then(() => qrInstanceRef.current?.clear()).catch(() => {});
      }
      setIsScanning(false);
      return;
    }
    if (confirmed) { handleNotThisShop(); return; }
    navigate('/home', { replace: true });
  }

  const title = isChange ? 'Change print shop' : 'Select your print shop';

  // ══════════════════════════════════════════════════════════════════════════
  //  Step 2 — Confirmation card
  // ══════════════════════════════════════════════════════════════════════════
  if (confirmed) {
    const { info } = confirmed;
    return (
      <div className="screen">
        <div className="screen-header">
          <button className="back-btn" onClick={handleBack}>←</button>
          <span className="screen-title">{title}</span>
        </div>

        <div className="screen-body" style={{ paddingTop: 24 }}>
          {/* Success header */}
          <div style={{ textAlign: 'center', marginBottom: 24 }}>
            <div style={{ fontSize: 48, marginBottom: 8 }}>✅</div>
            <p style={{ color: 'var(--muted)', fontSize: 14 }}>Found your print shop!</p>
          </div>

          {/* Shop card */}
          <div className="mgr-card" style={{
            maxWidth: 360, margin: '0 auto',
            border: '2px solid var(--primary, #4f46e5)',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
              <div
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 12,
                  background: 'var(--primary-wash)',
                  color: 'var(--primary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Store size={26} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 18, lineHeight: 1.2 }}>
                  {info.shopName}
                </div>
                {info.shopCode && (
                  <div style={{ fontSize: 13, color: 'var(--primary)', fontWeight: 600, marginTop: 3 }}>
                    Store Code: {info.shopCode}
                  </div>
                )}
                <div style={{ fontSize: 12, marginTop: 4 }}>
                  {info.paused ? (
                    <span style={{ color: 'var(--error-text)', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <PauseCircle size={14} /> Currently closed
                    </span>
                  ) : (
                    <span style={{ color: 'var(--success)', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <CheckCircle2 size={14} /> Open now
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div style={{
              display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 16,
              background: 'var(--surface, #f8fafc)', borderRadius: 8, padding: '10px 12px',
            }}>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>B&amp;W</div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>₹{info.priceBw.toFixed(2)}<span style={{ fontSize: 11, fontWeight: 400, color: 'var(--muted)' }}>/page</span></div>
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Colour</div>
                <div style={{ fontWeight: 600, fontSize: 15 }}>₹{info.priceColor.toFixed(2)}<span style={{ fontSize: 11, fontWeight: 400, color: 'var(--muted)' }}>/page</span></div>
              </div>
            </div>

            <Button
              variant="primary"
              fullWidth
              onClick={handleConfirm}
              style={{ marginBottom: 8 }}
            >
              {files.length > 0
                ? `Print here (${files.length} file${files.length !== 1 ? 's' : ''})`
                : 'Set as my print shop'
              }
            </Button>

            <Button
              variant="secondary"
              fullWidth
              onClick={handleNotThisShop}
            >
              Not this shop — try another code
            </Button>
          </div>

          {info.paused && (
            <div className="banner banner-info" style={{ maxWidth: 360, margin: '16px auto 0' }}>
              This shop is currently closed. You can still place an order — it will be processed when they reopen.
            </div>
          )}
        </div>
      </div>
    );
  }

  // ══════════════════════════════════════════════════════════════════════════
  //  Step 1 — Code entry & Camera QR Scanner
  // ══════════════════════════════════════════════════════════════════════════
  return (
    <div className="screen">
      <div className="screen-header">
        {(isChange || files.length > 0 || isScanning) && (
          <button className="back-btn" onClick={handleBack}>←</button>
        )}
        <span className="screen-title">{title}</span>
      </div>

      <div className="screen-body" style={{ paddingTop: 20 }}>
        {/* Camera Viewfinder */}
        {isScanning ? (
          <div style={{ maxWidth: 360, margin: '0 auto', textAlign: 'center' }}>
            <div style={{ marginBottom: 12, fontWeight: 600, fontSize: 15 }}>
              Point your camera at the shop's QR code
            </div>
            <div
              id="qr-camera-view"
              style={{
                width: '100%',
                borderRadius: 12,
                overflow: 'hidden',
                background: '#000',
                margin: '0 auto 16px',
              }}
            />
            <Button
              variant="secondary"
              fullWidth
              onClick={() => setIsScanning(false)}
            >
              Cancel camera scan
            </Button>
          </div>
        ) : (
          <>
            <div style={{ textAlign: 'center', marginBottom: 24 }}>
              <div
                style={{
                  width: 56,
                  height: 56,
                  borderRadius: 14,
                  background: 'var(--primary-wash)',
                  color: 'var(--primary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 12px',
                }}
              >
                <Store size={32} />
              </div>
              <p style={{ color: 'var(--muted)', fontSize: 14, lineHeight: 1.5, maxWidth: 300, margin: '0 auto' }}>
                {isChange
                  ? 'Scan the new shop’s counter QR code, or enter its 5-digit code.'
                  : 'Scan the QR code at your print shop counter, or enter the 5-digit code.'
                }
              </p>
            </div>

            <div className="mgr-card" style={{ maxWidth: 360, margin: '0 auto' }}>
              {/* Scan with Camera Button */}
              <Button
                type="button"
                variant="primary"
                fullWidth
                icon={<Camera size={18} />}
                onClick={() => setIsScanning(true)}
                style={{ marginBottom: 16 }}
              >
                Scan Shop QR with Camera
              </Button>

              <div style={{
                display: 'flex',
                alignItems: 'center',
                margin: '12px 0 16px',
                color: 'var(--muted)',
                fontSize: 12,
              }}>
                <div style={{ flex: 1, height: 1, background: 'var(--border, #e2e8f0)' }} />
                <span style={{ padding: '0 10px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>OR ENTER CODE</span>
                <div style={{ flex: 1, height: 1, background: 'var(--border, #e2e8f0)' }} />
              </div>

              <form onSubmit={handleVerify}>
                <div style={{ marginBottom: 12 }}>
                  <input
                    id="shop-slug-input"
                    type="text"
                    inputMode="numeric"
                    className="mgr-input"
                    placeholder="e.g. 10001 (or shop slug)"
                    value={slug}
                    onChange={e => { setSlug(e.target.value); setError(''); }}
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      fontSize: 16,
                      textAlign: 'center',
                      letterSpacing: '0.05em',
                    }}
                    disabled={loading}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </div>

                {cameraError && (
                  <div className="banner banner-error" style={{ marginBottom: 12 }}>
                    {cameraError}
                  </div>
                )}

                {error && (
                  <div className="banner banner-error" style={{ marginBottom: 12 }}>
                    {error}
                  </div>
                )}

                <Button
                  type="submit"
                  variant="secondary"
                  fullWidth
                  loading={loading}
                  disabled={loading || !slug.trim()}
                >
                  Verify code
                </Button>
              </form>
            </div>

            <p style={{ textAlign: 'center', marginTop: 20, fontSize: 12, color: 'var(--muted)' }}>
              The 5-digit store code is printed on the shop's CampusPrint QR poster.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
