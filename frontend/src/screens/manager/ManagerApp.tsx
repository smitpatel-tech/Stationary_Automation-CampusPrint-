import { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { Routes, Route, Navigate, Link, useLocation, useNavigate } from 'react-router-dom';
import { api, ApiError, getMgrSlug, setMgrSlug, type ShopMembership } from '../../api';
import { useAuth } from '../../context/AuthContext';
import './ManagerApp.css';
import Spinner from '../../components/Spinner';
import NotFoundScreen from '../NotFoundScreen';

// ─── Lazy Loaded Manager Tabs ────────────────────────────────────────────────
const ManagerOverview  = lazy(() => import('./ManagerOverview'));
const ManagerDashboard = lazy(() => import('./ManagerDashboard'));
const ManagerPrinters  = lazy(() => import('./ManagerPrinters'));
const ManagerSettings  = lazy(() => import('./ManagerSettings'));
const ManagerStats     = lazy(() => import('./ManagerStats'));
const ManagerPayments  = lazy(() => import('./ManagerPayments'));

// ─── Shop selector — shown when user has multiple shops ───────────────────────
function ShopSelector({
  memberships,
  onSelect,
}: {
  memberships: ShopMembership[];
  onSelect: (m: ShopMembership) => void;
}) {
  return (
    <div className="mgr-login-overlay">
      <div className="mgr-login-card">
        <div className="logo">CampusPrint</div>
        <div className="subtitle">Select your shop</div>
        <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 10, marginTop: 8 }}>
          {memberships.map(m => (
            <button
              key={m.shopId}
              className="mgr-btn mgr-btn-primary mgr-btn-full"
              onClick={() => onSelect(m)}
            >
              {m.shopName}
              <span style={{ marginLeft: 8, opacity: 0.7, fontSize: 12 }}>({m.role})</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────
export default function ManagerApp() {
  const { token, student, logout: studentLogout, isLoading: authLoading, isSuperAdmin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [memberships,    setMemberships]    = useState<ShopMembership[] | null>(null);
  const [slug,           setSlug]           = useState<string>(getMgrSlug());
  const [shopName,       setShopName]       = useState('CampusPrint');
  const [shopCode,       setShopCode]       = useState('');
  const [paused,         setPaused]         = useState(false);
  const [pendingCount,   setPendingCount]   = useState(0);
  const [queueCount,     setQueueCount]     = useState(0);
  const [sidebarOpen,    setSidebarOpen]    = useState(false);
  const [meLoading,      setMeLoading]      = useState(false);

  // ── Step 1: Detect ?shop= in URL ──────────────────────────────────────────
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const urlShop = params.get('shop');
    if (urlShop && urlShop.trim()) {
      const cleanSlug = urlShop.trim().toLowerCase();
      setMgrSlug(cleanSlug);
      setSlug(cleanSlug);
    }
  }, [location.search]);

  // ── Step 2: Fetch shop memberships ─────────────────────────────────────────
  useEffect(() => {
    if (!token) return;
    setMeLoading(true);
    api.get<{ user: unknown; memberships: ShopMembership[] }>('/api/auth/me')
      .then(res => {
        const mships = res.memberships ?? [];
        setMemberships(mships);

        const stored = getMgrSlug();
        const match = mships.find(m => m.shopSlug === stored);
        if (match) {
          setSlug(match.shopSlug);
          setShopName(match.shopName);
          setShopCode(match.shopCode ?? '');
        } else if (mships.length === 1 && !slug) {
          setMgrSlug(mships[0]!.shopSlug);
          setSlug(mships[0]!.shopSlug);
          setShopName(mships[0]!.shopName);
          setShopCode(mships[0]!.shopCode ?? '');
        }
      })
      .catch(err => {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          studentLogout();
        }
      })
      .finally(() => setMeLoading(false));
  }, [token, studentLogout]);

  // ── Step 2b: If slug is set, fetch public info to get display name & code ───
  useEffect(() => {
    if (!slug) return;
    api.get<{ shopName: string; shopCode?: string }>(`/api/s/${encodeURIComponent(slug)}/info`)
      .then(info => {
        if (info.shopName) setShopName(info.shopName);
        if (info.shopCode) setShopCode(info.shopCode);
      })
      .catch(() => {});
  }, [slug]);

  // ── Step 3: Fetch initial paused state from settings ───────────────────────
  useEffect(() => {
    if (!slug) return;
    api.get<Record<string, string>>(`/api/shops/${slug}/settings`)
      .then(settings => {
        setPaused(settings.paused === 'true');
      })
      .catch(() => {});
  }, [slug]);

  // ── Polling for badges (Queue count & Pending payment count) ───────────────
  const pollCounts = useCallback(async () => {
    if (!slug) return;
    try {
      const [payRes, queueRes] = await Promise.allSettled([
        api.get<{ counts: { pending: number } }>(`/api/shops/${slug}/payments?tab=pending`),
        api.get<{ active: { status: string }[] }>(`/api/shops/${slug}/queue`),
      ]);

      if (payRes.status === 'fulfilled') {
        setPendingCount(payRes.value.counts?.pending ?? 0);
      }
      if (queueRes.status === 'fulfilled') {
        const nonDraftActive = (queueRes.value.active ?? []).filter(o => o.status !== 'DRAFT');
        setQueueCount(nonDraftActive.length);
      }
    } catch {
      // ignore poll errors
    }
  }, [slug]);

  useEffect(() => {
    pollCounts();
    const t = setInterval(pollCounts, 15000);
    return () => clearInterval(t);
  }, [pollCounts]);

  // ── Toggle Open / Closed ──────────────────────────────────────────────────
  const handleTogglePaused = async () => {
    if (!slug) return;
    const nextPaused = !paused;
    setPaused(nextPaused); // Optimistic UI
    try {
      await api.post(`/api/shops/${slug}/settings`, { paused: nextPaused ? 'true' : 'false' });
    } catch (err) {
      setPaused(!nextPaused); // Revert on failure
      alert(`Failed to update shop status: ${(err as Error).message}`);
    }
  };

  const handleLogout = () => {
    studentLogout();
    localStorage.removeItem('campusprint_manager_slug');
    navigate('/login', { replace: true });
  };

  const handleSelectShop = (m: ShopMembership) => {
    setMgrSlug(m.shopSlug);
    setSlug(m.shopSlug);
    setShopName(m.shopName);
    setShopCode(m.shopCode ?? '');
  };

  const closeDrawer = () => setSidebarOpen(false);

  // ── Loading states ─────────────────────────────────────────────────────────
  if (authLoading || meLoading || (token && memberships === null)) {
    return <Spinner fullscreen />;
  }

  if (!token || (!isSuperAdmin && memberships !== null && memberships.length === 0)) {
    return <NotFoundScreen />;
  }

  if (!isSuperAdmin && memberships !== null && memberships.length > 1 && !slug) {
    return <ShopSelector memberships={memberships} onSelect={handleSelectShop} />;
  }

  const isActive = (path: string) => {
    if (path === '') {
      return location.pathname === '/manager' || location.pathname === '/manager/';
    }
    return location.pathname.startsWith(`/manager${path}`);
  };

  return (
    <div className="mgr-layout">
      {/* Mobile Drawer Overlay */}
      <div
        className={`mgr-overlay ${sidebarOpen ? 'open' : ''}`}
        onClick={closeDrawer}
        aria-hidden="true"
      />

      {/* Fixed Left Sidebar (220px desktop, drawer on mobile) */}
      <aside className={`mgr-sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="mgr-sidebar-brand">CampusPrint</div>
        <div className="mgr-sidebar-shopname">{shopName}</div>

        {/* Open / Closed Toggle Switch */}
        <div className="mgr-shop-toggle">
          <label className="mgr-toggle-switch">
            <input
              type="checkbox"
              checked={!paused}
              onChange={handleTogglePaused}
              aria-label="Toggle shop open or closed"
            />
            <span className={`mgr-toggle-track ${!paused ? 'on' : ''}`} />
          </label>
          <span className={`mgr-toggle-label ${!paused ? 'open' : 'closed'}`}>
            {!paused ? 'OPEN' : 'CLOSED'}
          </span>
        </div>

        <div className="mgr-divider" />

        {/* Navigation Links */}
        <nav className="mgr-nav">
          <Link
            to="/manager"
            onClick={closeDrawer}
            className={`mgr-nav-link ${isActive('') ? 'active' : ''}`}
          >
            <span>Overview</span>
          </Link>

          <Link
            to="/manager/queue"
            onClick={closeDrawer}
            className={`mgr-nav-link ${isActive('/queue') ? 'active' : ''}`}
          >
            <span>Queue</span>
            {queueCount > 0 && <span className="mgr-nav-badge">{queueCount}</span>}
          </Link>

          <Link
            to="/manager/payments"
            onClick={closeDrawer}
            className={`mgr-nav-link ${isActive('/payments') ? 'active' : ''}`}
          >
            <span>Payments</span>
            {pendingCount > 0 && (
              <span className="mgr-nav-badge" style={{ background: '#ef4444' }}>
                {pendingCount}
              </span>
            )}
          </Link>

          <Link
            to="/manager/printers"
            onClick={closeDrawer}
            className={`mgr-nav-link ${isActive('/printers') ? 'active' : ''}`}
          >
            <span>Printers</span>
          </Link>

          <Link
            to="/manager/stats"
            onClick={closeDrawer}
            className={`mgr-nav-link ${isActive('/stats') ? 'active' : ''}`}
          >
            <span>Stats</span>
          </Link>

          <Link
            to="/manager/settings"
            onClick={closeDrawer}
            className={`mgr-nav-link ${isActive('/settings') ? 'active' : ''}`}
          >
            <span>Settings</span>
          </Link>
        </nav>

        {/* Bottom User Area */}
        <div className="mgr-sidebar-bottom">
          <div className="mgr-sidebar-username">{student?.name}</div>

          {(memberships?.length ?? 0) > 1 && (
            <button
              className="mgr-sidebar-btn"
              onClick={() => {
                localStorage.removeItem('campusprint_manager_slug');
                setSlug('');
                closeDrawer();
              }}
            >
              Switch shop (if &gt;1 shop)
            </button>
          )}

          {isSuperAdmin && (
            <Link
              to="/admin"
              onClick={closeDrawer}
              className="mgr-sidebar-btn"
              style={{ color: '#4f46e5', fontWeight: 600 }}
            >
              ⚡ Super Admin
            </Link>
          )}

          <button className="mgr-sidebar-btn" onClick={handleLogout}>
            Sign out
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="mgr-content">
        {/* Mobile Top Bar */}
        <div className="mgr-mobile-bar">
          <button
            className="mgr-hamburger"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open menu"
          >
            ☰ Menu
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 13, fontWeight: 700 }} className={!paused ? 'mgr-toggle-label open' : 'mgr-toggle-label closed'}>
              {!paused ? 'OPEN' : 'CLOSED'}
            </span>
            <label className="mgr-toggle-switch">
              <input
                type="checkbox"
                checked={!paused}
                onChange={handleTogglePaused}
                aria-label="Toggle shop open or closed"
              />
              <span className={`mgr-toggle-track ${!paused ? 'on' : ''}`} />
            </label>
          </div>
        </div>

        {/* Screen Routing */}
        <Suspense fallback={<div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}><Spinner /></div>}>
          <Routes>
            <Route
              path="/"
              element={
                <ManagerOverview
                  slug={slug}
                  shopName={shopName}
                  shopCode={shopCode}
                  paused={paused}
                  onTogglePaused={handleTogglePaused}
                />
              }
            />
            <Route path="/queue" element={<ManagerDashboard slug={slug} />} />
            <Route path="/payments" element={<ManagerPayments slug={slug} />} />
            <Route path="/printers" element={<ManagerPrinters slug={slug} />} />
            <Route path="/stats" element={<ManagerStats slug={slug} />} />
            <Route path="/settings" element={<ManagerSettings slug={slug} shopCode={shopCode} onPausedChange={p => setPaused(p)} />} />
            <Route path="*" element={<Navigate to="/manager" replace />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
}
