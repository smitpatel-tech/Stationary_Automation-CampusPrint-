/**
 * AdminApp.tsx — Super-admin portal (/admin)
 *
 * Accessible only to users whose email is in SUPER_ADMIN_EMAILS env var.
 * On load: calls GET /api/auth/me (to confirm login) then GET /api/admin/shops.
 * If the backend returns 403, shows "Access denied" and redirects to home.
 *
 * Routes:
 *   /admin          → shop list
 *   /admin/new      → create shop form
 */

import { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { Routes, Route, Link, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../../api';
import { useAuth } from '../../context/AuthContext';
import { LoadingScreen } from '../../components/ui/LoadingScreen';

const AdminShopList   = lazy(() => import('./AdminShopList'));
const AdminCreateShop = lazy(() => import('./AdminCreateShop'));

export interface AdminShop {
  id:             string;
  slug:           string;
  code?:          string;
  name:           string;
  status:         'active' | 'suspended';
  maxDevices?:    number;
  activeDevices?: number;
  createdAt:      string;
}

export default function AdminApp() {
  const navigate = useNavigate();
  const { logout } = useAuth();
  const [shops,   setShops]   = useState<AdminShop[]>([]);
  const [loading, setLoading] = useState(true);
  const [denied,  setDenied]  = useState(false);
  const [error,   setError]   = useState('');

  const fetchShops = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api.get<{ shops: AdminShop[] }>('/api/admin/shops');
      setShops(data.shops);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        setDenied(true);
      } else if (err instanceof ApiError && err.status === 401) {
        navigate('/login?next=/admin', { replace: true });
      } else {
        setError(err instanceof Error ? err.message : 'Unknown error');
      }
    } finally {
      setLoading(false);
    }
  }, [navigate]);

  useEffect(() => { fetchShops(); }, [fetchShops]);

  if (loading) {
    return (
      <div style={styles.page}>
        <p style={{ color: '#64748b' }}>Loading…</p>
      </div>
    );
  }

  if (denied) {
    return (
      <div style={styles.page}>
        <div style={styles.card}>
          <h2 style={styles.title}>Access Denied</h2>
          <p style={{ color: '#64748b', marginBottom: 16 }}>
            Your account is not a super-admin. Contact the platform owner.
          </p>
          <Link to="/home" style={styles.linkBtn}>Go to home</Link>
        </div>
      </div>
    );
  }

  return (
    <div style={styles.page}>
      {/* Header */}
      <div style={styles.header}>
        <div>
          <span style={styles.logo}>CampusPrint</span>
          <span style={styles.badge}>Super Admin</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <Link to="/home" style={{ color: '#64748b', fontSize: 13, textDecoration: 'none' }}>
            ← Back to student app
          </Link>
          <button
            onClick={() => { logout(); navigate('/login', { replace: true }); }}
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              color: '#ef4444',
              fontSize: 13,
              fontWeight: 500,
            }}
          >
            Sign out
          </button>
        </div>
      </div>

      {error && (
        <div style={styles.errorBanner}>{error}</div>
      )}

      <Suspense fallback={<LoadingScreen />}>
        <Routes>
          <Route
            index
            element={
              <AdminShopList
                shops={shops}
                onRefresh={fetchShops}
              />
            }
          />
          <Route
            path="new"
            element={
              <AdminCreateShop
                onCreated={() => { fetchShops(); navigate('/admin'); }}
              />
            }
          />
        </Routes>
      </Suspense>
    </div>
  );
}

// ─── Inline styles (matches manager palette) ──────────────────────────────────
const styles: Record<string, React.CSSProperties> = {
  page: {
    minHeight:  '100vh',
    background: '#f1f5f9',
    padding:    '20px 16px',
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
  },
  header: {
    display:        'flex',
    justifyContent: 'space-between',
    alignItems:     'center',
    marginBottom:   24,
  },
  logo: {
    fontSize:   18,
    fontWeight: 800,
    color:      '#4f46e5',
    marginRight: 8,
  },
  badge: {
    background:  '#ede9fe',
    color:       '#6d28d9',
    fontSize:    11,
    fontWeight:  700,
    padding:     '2px 8px',
    borderRadius: 10,
  },
  card: {
    background:   '#fff',
    border:       '1px solid #e2e8f0',
    borderRadius: 8,
    padding:      24,
    maxWidth:     480,
    margin:       '40px auto',
    textAlign:    'center',
  },
  title: {
    fontSize:     18,
    fontWeight:   700,
    marginBottom: 8,
    color:        '#1e293b',
  },
  linkBtn: {
    display:        'inline-block',
    background:     '#4f46e5',
    color:          '#fff',
    padding:        '8px 20px',
    borderRadius:   6,
    textDecoration: 'none',
    fontWeight:     600,
    fontSize:       14,
  },
  errorBanner: {
    background:   '#fee2e2',
    color:        '#991b1b',
    padding:      '10px 14px',
    borderRadius: 6,
    fontSize:     13,
    marginBottom: 16,
  },
};
