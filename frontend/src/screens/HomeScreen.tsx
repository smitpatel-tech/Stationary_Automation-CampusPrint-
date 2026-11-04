import { useRef, useState, useEffect, useCallback } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import {
  UploadCloud,
  Store,
  Bell,
  ChevronRight,
  ArrowRight,
  Sparkles,
  ShieldAlert,
  Info,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useShop } from '../context/ShopContext';
import { api, type Order } from '../api';
import { getSharedFiles } from '../hooks/useSharedFiles';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { StatusBadge } from '../components/ui/StatusBadge';
import { OrderCardSkeleton } from '../components/ui/Skeleton';
import { formatOrderDate } from '../utils/date';
import { subscribeToPush } from '../utils/push';

const ACCEPTED = '.pdf,.jpg,.jpeg,.png';
const MAX_SIZE = 20 * 1024 * 1024; // 20 MB

interface OrderWithDetails extends Order {
  files?: Array<{ filename: string; page_count: number; copies: number }>;
}

export default function HomeScreen() {
  const { student, isSuperAdmin, memberships } = useAuth();
  const { studentShop, studentShopCode, studentShopName } = useShop();
  const navigate = useNavigate();
  const location = useLocation();
  const fileRef = useRef<HTMLInputElement>(null);

  const [recentOrders, setRecentOrders] = useState<OrderWithDetails[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [error, setError] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [pushState, setPushState] = useState<'idle' | 'asking' | 'granted' | 'denied'>('idle');
  const [showPickerPrompt, setShowPickerPrompt] = useState(false);
  const [showInstall, setShowInstall] = useState(false);
  const deferredPromptRef = useRef<Event & { prompt(): void } | null>(null);

  // ── Fetch Recent Orders ───────────────────────────────────────────────────
  useEffect(() => {
    let mounted = true;
    api.get<{ orders: OrderWithDetails[] }>('/api/orders')
      .then((res) => {
        if (mounted) {
          setRecentOrders((res.orders || []).slice(0, 4));
          setOrdersLoading(false);
        }
      })
      .catch(() => {
        if (mounted) setOrdersLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  // ── Check for files shared via Web Share Target ───────────────────────────
  useEffect(() => {
    const params = new URLSearchParams(location.search);

    if (params.get('open_picker') === '1') {
      navigate('/home', { replace: true });
      setShowPickerPrompt(true);
      return;
    }

    if (params.get('incoming') === 'share') {
      navigate('/home', { replace: true });
      getSharedFiles().then((files) => {
        if (files && files.length > 0) {
          processFiles(files);
        }
      }).catch(() => {});
    }
  }, [navigate, location.search]);

  // ── Push Notification Check ───────────────────────────────────────────────
  useEffect(() => {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) return;
    if (Notification.permission === 'granted') { setPushState('granted'); return; }
    if (Notification.permission === 'denied')  { setPushState('denied'); return; }
    const t = setTimeout(() => setPushState('asking'), 1500);
    return () => clearTimeout(t);
  }, []);

  // ── PWA Install Prompt ────────────────────────────────────────────────────
  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      deferredPromptRef.current = e as Event & { prompt(): void };
      setShowInstall(true);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  async function handleEnablePush() {
    const permission = await Notification.requestPermission();
    if (permission === 'granted') {
      const ok = await subscribeToPush();
      setPushState(ok ? 'granted' : 'idle');
    } else {
      setPushState('denied');
    }
  }

  const processFiles = useCallback((files: File[]) => {
    setError('');
    if (files.length === 0) return;
    const oversized = files.filter((f) => f.size > MAX_SIZE);
    if (oversized.length > 0) {
      setError(`${oversized.map((f) => f.name).join(', ')} exceed${oversized.length === 1 ? 's' : ''} the 20 MB limit.`);
      return;
    }
    // Lazy shop selection: detour if no shop selected yet
    if (!studentShop && !isSuperAdmin && memberships.length === 0) {
      navigate('/shop-select', { state: { files, returnTo: '/confirm' } });
      return;
    }
    navigate('/confirm', { state: { files } });
  }, [navigate, studentShop, isSuperAdmin, memberships]);

  function handleFilesChosen(e: React.ChangeEvent<HTMLInputElement>) {
    const chosen = Array.from(e.target.files ?? []);
    e.target.value = '';
    processFiles(chosen);
  }

  // Drag and drop handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      processFiles(Array.from(e.dataTransfer.files));
    }
  };

  const firstName = student?.name?.split(' ')[0] ?? 'there';

  return (
    <div className="home-screen-root">
      {/* Hidden File Input */}
      <input
        ref={fileRef}
        type="file"
        accept={ACCEPTED}
        multiple
        style={{ display: 'none' }}
        onChange={handleFilesChosen}
      />

      {/* Header section (Responsive: greeting on left, shop selector on right for desktop) */}
      <header className="home-header-row">
        <div className="home-greeting-col">
          <span className="home-eyebrow">Good morning</span>
          <h1 className="home-title font-heading">Hi, {firstName}</h1>
          <p className="home-subtitle">What would you like to print today?</p>
        </div>

        {/* Shop selector card */}
        {!isSuperAdmin && memberships.length === 0 && (
          <div className="home-shop-card-wrap">
            {studentShop ? (
              <div className="home-shop-chip">
                <div className="home-shop-info">
                  <span className="home-shop-label">Printing at</span>
                  <strong className="home-shop-name">
                    {studentShopName ? `${studentShopName}` : studentShop}
                    {studentShopCode ? ` · ${studentShopCode}` : ''}
                  </strong>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/shop-select', { state: { isChange: true, returnTo: '/home' } })}
                  className="home-shop-change-btn"
                >
                  Change
                </button>
              </div>
            ) : (
              <div className="home-shop-chip">
                <span className="home-shop-label">No print shop chosen</span>
                <button
                  type="button"
                  onClick={() => navigate('/shop-select', { state: { returnTo: '/home' } })}
                  className="home-shop-change-btn"
                >
                  Choose shop
                </button>
              </div>
            )}
          </div>
        )}
      </header>

      {error && (
        <div className="home-banner-error" role="alert">
          {error}
        </div>
      )}

      {/* Share fallback prompt (Android URI) */}
      {showPickerPrompt && (
        <Card variant="tint-warning" style={{ marginBottom: 16, padding: 16 }}>
          <strong style={{ fontSize: 14 }}>One more tap needed</strong>
          <p style={{ fontSize: 13, margin: '4px 0 12px', color: '#78350f' }}>
            Tap below to pick the file from your phone storage.
          </p>
          <Button
            variant="primary"
            fullWidth
            onClick={() => {
              setShowPickerPrompt(false);
              fileRef.current?.click();
            }}
          >
            Pick your file
          </Button>
        </Card>
      )}

      {/* Top Action Grid: Large dashed upload box + Notification card */}
      <div className="home-actions-grid">
        {/* Large Dashed Upload Box */}
        <div
          className={`home-upload-dropzone ${isDragging ? 'is-dragging' : ''}`}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={() => fileRef.current?.click()}
          role="button"
          tabIndex={0}
          aria-label="Upload files to print. PDF, JPG, or PNG up to 20 MB each."
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileRef.current?.click();
            }
          }}
        >
          <div className="home-upload-icon-box" aria-hidden="true">
            <UploadCloud size={28} />
          </div>

          <div className="home-upload-text">
            <h2 className="home-upload-title">Drop files here to print</h2>
            <p className="home-upload-desc">PDF, JPG or PNG · up to 20 MB each</p>
          </div>

          <Button
            type="button"
            variant="primary"
            size="md"
            className="home-upload-btn"
            onClick={(e) => {
              e.stopPropagation();
              fileRef.current?.click();
            }}
          >
            Choose files
          </Button>
        </div>

        {/* Notification Opt-In Card (matches Wireframe 2) */}
        {pushState === 'asking' && (
          <Card variant="tint-warning" className="home-notif-card">
            <div className="home-notif-content">
              <strong className="home-notif-title">Get notified when ready</strong>
              <p className="home-notif-desc">No need to keep the app open</p>
            </div>
            <button
              type="button"
              className="home-notif-btn"
              onClick={handleEnablePush}
            >
              Enable
            </button>
          </Card>
        )}
      </div>

      {/* Tip for faster uploads (Web wireframe 10) */}
      <div className="home-speed-tip-wrap">
        <div className="home-speed-tip">
          <Info size={16} className="home-speed-icon" aria-hidden="true" />
          <p>
            <strong>Tip for faster uploads:</strong> Smaller files upload quicker. We will keep your progress if the connection drops.
          </p>
        </div>
      </div>

      {/* Recent Orders Section */}
      <section className="home-recent-section" aria-label="Recent orders">
        <div className="home-section-header">
          <h2 className="home-section-title">Recent orders</h2>
          <Link to="/orders" className="home-section-link">
            <span>View all</span>
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
        </div>

        {ordersLoading ? (
          <div className="home-orders-skeletons">
            <OrderCardSkeleton />
            <OrderCardSkeleton />
          </div>
        ) : recentOrders.length === 0 ? (
          <div className="home-orders-empty">
            <p>No orders yet. Choose your files above to print your first document.</p>
          </div>
        ) : (
          <>
            {/* Mobile Cards View (<1024px) */}
            <div className="home-orders-mobile-list">
              {recentOrders.map((order) => (
                <Link
                  key={order.id}
                  to={`/status/${order.id}`}
                  className="home-order-mobile-card"
                >
                  <div className="home-order-card-icon" aria-hidden="true">
                    <span className="home-order-token-digit">
                      {order.token ? order.token.slice(-3) : '#'}
                    </span>
                  </div>

                  <div className="home-order-card-info">
                    <div className="home-order-card-top">
                      <span className="home-order-name">
                        {order.files?.[0]?.filename || (order.token ? `Order ${order.token}` : 'Print Order')}
                      </span>
                      <strong className="home-order-price">
                        ₹{(+order.price).toFixed(2)}
                      </strong>
                    </div>

                    <div className="home-order-card-bottom">
                      <StatusBadge status={order.status} />
                      <span className="home-order-date">
                        {formatOrderDate(order.created_at)}
                      </span>
                    </div>
                  </div>
                </Link>
              ))}
            </div>

            {/* Desktop Table View (≥1024px) */}
            <div className="home-orders-desktop-table-wrap">
              <table className="home-orders-table">
                <thead>
                  <tr>
                    <th scope="col">File</th>
                    <th scope="col">Date</th>
                    <th scope="col">Status</th>
                    <th scope="col" style={{ textAlign: 'right' }}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {recentOrders.map((order) => (
                    <tr
                      key={order.id}
                      onClick={() => navigate(`/status/${order.id}`)}
                      className="home-table-row-clickable"
                    >
                      <td className="home-table-file-cell">
                        <strong>
                          {order.files?.[0]?.filename || (order.token ? `Order ${order.token}` : 'Print Document')}
                        </strong>
                      </td>
                      <td className="home-table-date-cell">
                        {formatOrderDate(order.created_at)}
                      </td>
                      <td>
                        <StatusBadge status={order.status} />
                      </td>
                      <td className="home-table-price-cell">
                        ₹{(+order.price).toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Staff / Admin Quick Links */}
      {(isSuperAdmin || memberships.length > 0) && (
        <div className="home-staff-links">
          {isSuperAdmin && (
            <Link to="/admin" className="home-staff-pill">
              <ShieldAlert size={16} />
              <span>Super Admin Portal</span>
            </Link>
          )}
          {memberships.length > 0 && (
            <Link to="/manager" className="home-staff-pill">
              <Store size={16} />
              <span>Manager Dashboard</span>
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
