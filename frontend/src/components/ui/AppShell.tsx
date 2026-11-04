import React from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Printer,
  FileText,
  User,
  Bell,
  LogOut,
  Wifi,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useNetworkStatus } from '../../hooks/useNetworkStatus';
import { Banner } from './Banner';
import { NoInternetScreen } from './NoInternetScreen';

export interface AppShellProps {
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({ children }) => {
  const { logout, student } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const {
    isOnline,
    isWeakConnection,
    dismissWeakBanner,
    checkConnection,
  } = useNetworkStatus();

  // Hide standard tab bar / sidebar on special full-flow screens if needed,
  // or show it everywhere across student screens.
  // The wireframe shows the sidebar on Dashboard and tab bar on Home/Orders/Profile.
  const isAuthScreen = location.pathname === '/login';

  if (!isOnline && !isAuthScreen) {
    return (
      <NoInternetScreen
        onRetry={checkConnection}
        onViewDrafts={() => navigate('/orders')}
      />
    );
  }

  return (
    <div className="student-shell">
      {/* Weak connection top banner (matches Wireframe 10) */}
      {isWeakConnection && (
        <aside aria-label="Network status">
          <Banner
            variant="warning"
            icon={<Wifi size={18} aria-hidden="true" />}
            title="Weak connection"
            message="Uploads may take longer than usual. Switch to Wi-Fi for best results."
            onDismiss={dismissWeakBanner}
            action={
              <button
                type="button"
                className="ui-banner-link-btn"
                onClick={dismissWeakBanner}
              >
                Hide
              </button>
            }
          />
        </aside>
      )}

      <div className="student-layout">
        {/* Web Left Sidebar (≥1024px) */}
        {!isAuthScreen && (
          <aside className="student-sidebar" aria-label="Main Navigation">
            <div className="student-sidebar-brand">
              <div className="student-brand-logo" aria-hidden="true">CP</div>
              <span className="student-brand-name font-heading">CampusPrint</span>
            </div>

            <nav className="student-sidebar-nav" aria-label="Desktop Nav">
              <NavLink
                to="/home"
                className={({ isActive }) =>
                  `student-nav-item ${isActive ? 'active' : ''}`
                }
              >
                <Printer size={18} aria-hidden="true" />
                <span>New print</span>
              </NavLink>

              <NavLink
                to="/orders"
                className={({ isActive }) =>
                  `student-nav-item ${isActive ? 'active' : ''}`
                }
              >
                <FileText size={18} aria-hidden="true" />
                <span>My orders</span>
              </NavLink>

              <NavLink
                to="/notifications"
                className={({ isActive }) =>
                  `student-nav-item ${isActive ? 'active' : ''}`
                }
              >
                <Bell size={18} aria-hidden="true" />
                <span>Notifications</span>
              </NavLink>

              <NavLink
                to="/profile"
                className={({ isActive }) =>
                  `student-nav-item ${isActive ? 'active' : ''}`
                }
              >
                <User size={18} aria-hidden="true" />
                <span>Profile</span>
              </NavLink>
            </nav>

            <div className="student-sidebar-footer">
              <button
                type="button"
                onClick={logout}
                className="student-nav-item student-logout-btn"
              >
                <LogOut size={18} aria-hidden="true" />
                <span>Sign out</span>
              </button>
            </div>
          </aside>
        )}

        {/* Main Content Area */}
        <main className="student-main">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Tab Bar (<768px, shown on student screens) */}
      {!isAuthScreen && (
        <nav className="student-bottom-tabs" aria-label="Mobile Navigation">
          <NavLink
            to="/home"
            className={({ isActive }) =>
              `student-tab-item ${isActive ? 'active' : ''}`
            }
          >
            <Printer size={20} aria-hidden="true" />
            <span>Print</span>
          </NavLink>

          <NavLink
            to="/orders"
            className={({ isActive }) =>
              `student-tab-item ${isActive ? 'active' : ''}`
            }
          >
            <FileText size={20} aria-hidden="true" />
            <span>Orders</span>
          </NavLink>

          <NavLink
            to="/profile"
            className={({ isActive }) =>
              `student-tab-item ${isActive ? 'active' : ''}`
            }
          >
            <User size={20} aria-hidden="true" />
            <span>Profile</span>
          </NavLink>
        </nav>
      )}
    </div>
  );
};
