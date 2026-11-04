import { lazy, Suspense, type ReactNode } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import { LoadingScreen } from './components/ui/LoadingScreen';
import { AppShell } from './components/ui/AppShell';

// ─── Core Student / Auth Screens (Lazy loaded on demand) ───────────────────────
const LoginScreen         = lazy(() => import('./screens/LoginScreen'));
const ProfileScreen       = lazy(() => import('./screens/ProfileScreen'));
const ShopSelectScreen    = lazy(() => import('./screens/ShopSelectScreen'));
const HomeScreen          = lazy(() => import('./screens/HomeScreen'));
const ShareConfirmScreen  = lazy(() => import('./screens/ShareConfirmScreen'));
const FileOptionsScreen   = lazy(() => import('./screens/FileOptionsScreen'));
const QuoteScreen         = lazy(() => import('./screens/QuoteScreen'));
const PaymentScreen       = lazy(() => import('./screens/PaymentScreen'));
const StatusScreen        = lazy(() => import('./screens/StatusScreen'));
const MyOrdersScreen      = lazy(() => import('./screens/MyOrdersScreen'));
const NotificationsScreen = lazy(() => import('./screens/NotificationsScreen'));
const NotFoundScreen      = lazy(() => import('./screens/NotFoundScreen'));

// ─── Privileged Screens (Lazy loaded ONLY after security checks pass) ─────────
// Security Invariant: Students can NEVER download or trigger network requests
// for Manager or Admin bundles. The guard checks memberships/isSuperAdmin BEFORE
// the lazy component is rendered.
const ManagerApp          = lazy(() => import('./screens/manager/ManagerApp'));
const AdminApp            = lazy(() => import('./screens/admin/AdminApp'));

// ─── Standard Protected Guard ────────────────────────────────────────────────
function ProtectedRoute({ children, withShell = true }: { children: ReactNode; withShell?: boolean }) {
  const { token, student, isSuperAdmin, isLoading } = useAuth();

  if (isLoading) return <LoadingScreen />;
  if (!token) return <Navigate to="/login" replace />;

  // Force profile completion before anything else (bypassed for super admin)
  const isProfileComplete = Boolean(student?.profileComplete ?? student?.profile_complete);
  if (!isSuperAdmin && student && !isProfileComplete) return <Navigate to="/profile" replace />;

  if (withShell) {
    return <AppShell>{children}</AppShell>;
  }

  return <>{children}</>;
}

// ─── Manager Gate Guard ──────────────────────────────────────────────────────
// Prevents students / non-shop-managers from downloading or accessing ManagerApp
function ManagerRouteGuard() {
  const { token, memberships, isLoading } = useAuth();

  if (isLoading) return <LoadingScreen />;
  if (!token) return <Navigate to="/login?next=/manager" replace />;

  // Strict check: User MUST have at least one shop membership to download/render ManagerApp
  if (!memberships || memberships.length === 0) {
    return <Navigate to="/home" replace />;
  }

  return (
    <Suspense fallback={<LoadingScreen />}>
      <ManagerApp />
    </Suspense>
  );
}

// ─── Super Admin Gate Guard ──────────────────────────────────────────────────
// Prevents standard users / students from downloading or accessing AdminApp
function AdminRouteGuard() {
  const { token, isSuperAdmin, isLoading } = useAuth();

  if (isLoading) return <LoadingScreen />;
  if (!token) return <Navigate to="/login?next=/admin" replace />;

  // Strict check: User MUST be verified super admin to download/render AdminApp
  if (!isSuperAdmin) {
    return <Navigate to="/home" replace />;
  }

  return (
    <Suspense fallback={<LoadingScreen />}>
      <AdminApp />
    </Suspense>
  );
}

// ─── Root Redirect (Role-based entry point) ──────────────────────────────────
function RootRedirect() {
  const { token, isSuperAdmin, memberships, student, isLoading } = useAuth();

  if (isLoading) return <LoadingScreen />;
  if (!token) return <Navigate to="/login" replace />;

  const isProfileComplete = Boolean(student?.profileComplete ?? student?.profile_complete);
  if (!isSuperAdmin && student && !isProfileComplete) return <Navigate to="/profile" replace />;

  if (isSuperAdmin) return <Navigate to="/admin" replace />;
  if (memberships.length > 0) return <Navigate to="/manager" replace />;

  // Pure students always land on /home — shop selection happens lazily when they upload
  return <Navigate to="/home" replace />;
}

// ─── App ──────────────────────────────────────────────────────────────────────
export default function App() {
  const { isLoading } = useAuth();
  if (isLoading) return <LoadingScreen />;

  return (
    <Suspense fallback={<LoadingScreen />}>
      <Routes>
        <Route path="/"          element={<RootRedirect />} />
        <Route path="/login"     element={<LoginScreen />} />
        <Route path="/profile"   element={<ProtectedRoute><ProfileScreen /></ProtectedRoute>} />
        <Route path="/shop-select" element={<ShopSelectScreen />} />

        <Route path="/home"          element={<ProtectedRoute><HomeScreen /></ProtectedRoute>} />
        <Route path="/orders"        element={<ProtectedRoute><MyOrdersScreen /></ProtectedRoute>} />
        <Route path="/notifications" element={<ProtectedRoute><NotificationsScreen /></ProtectedRoute>} />

        <Route path="/confirm" element={<ProtectedRoute><ShareConfirmScreen /></ProtectedRoute>} />
        <Route path="/options/:orderId" element={<ProtectedRoute><FileOptionsScreen /></ProtectedRoute>} />

        {/* Order flow */}
        <Route path="/quote/:orderId"   element={<ProtectedRoute><QuoteScreen   /></ProtectedRoute>} />
        <Route path="/payment/:orderId" element={<ProtectedRoute><PaymentScreen /></ProtectedRoute>} />
        <Route path="/status/:orderId"  element={<ProtectedRoute><StatusScreen  /></ProtectedRoute>} />

        {/* Stage B: Manager Dashboard — Gated to shop members only */}
        <Route path="/manager/*" element={<ManagerRouteGuard />} />

        {/* Stage 8D: Super-admin portal — Gated to super admins only */}
        <Route path="/admin/*"   element={<AdminRouteGuard />} />

        {/* Catch-all */}
        <Route path="*" element={<NotFoundScreen />} />
      </Routes>
    </Suspense>
  );
}
