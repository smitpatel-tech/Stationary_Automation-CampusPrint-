import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';
import type { Student, ShopMembership, AuthMeResponse, DefaultShopInfo } from '../api';

// ─── Types ────────────────────────────────────────────────────────────────────
interface AuthCtx {
  token:         string | null;
  student:       Student | null;
  defaultShop:   DefaultShopInfo | null;
  isLoading:     boolean;
  isSuperAdmin:  boolean;
  memberships:   ShopMembership[];
  login:         (token: string, student: Student, isSuperAdmin?: boolean, memberships?: ShopMembership[], defaultShop?: DefaultShopInfo | null) => void;
  updateStudent: (student: Student) => void;
  setDefaultShop:(shop: DefaultShopInfo | null) => void;
  logout:        () => void;
}

const TOKEN_KEY       = 'campusprint_token';
const STUDENT_KEY     = 'campusprint_student';
const SUPERADMIN_KEY  = 'campusprint_is_super_admin';
const MEMBERSHIPS_KEY = 'campusprint_memberships';

// ─── Context ──────────────────────────────────────────────────────────────────
const AuthContext = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token,        setToken]        = useState<string | null>(null);
  const [student,      setStudent]      = useState<Student | null>(null);
  const [defaultShop,  setDefaultShop]  = useState<DefaultShopInfo | null>(null);
  const [isSuperAdmin, setIsSuperAdmin] = useState<boolean>(() => {
    try { return JSON.parse(localStorage.getItem(SUPERADMIN_KEY) ?? 'false'); } catch { return false; }
  });
  const [memberships,  setMemberships]  = useState<ShopMembership[]>(() => {
    try { return JSON.parse(localStorage.getItem(MEMBERSHIPS_KEY) ?? '[]'); } catch { return []; }
  });
  const [isLoading,    setIsLoading]    = useState(true);

  // Restore session on first render — always re-validate with server so that
  // profile_complete and other fields are never stale from localStorage cache.
  useEffect(() => {
    const savedToken = localStorage.getItem(TOKEN_KEY);
    if (!savedToken) {
      setIsLoading(false);
      return;
    }

    // Optimistically set token so guards don't flash the login screen
    setToken(savedToken);

    // Re-fetch fresh user data from server
    fetch('/api/auth/me', {
      headers: {
        'Authorization': `Bearer ${savedToken}`,
        'ngrok-skip-browser-warning': 'true',
      },
    })
      .then(async (res) => {
        if (!res.ok) {
          // Session expired or invalid — clear everything
          localStorage.removeItem(TOKEN_KEY);
          localStorage.removeItem(STUDENT_KEY);
          localStorage.removeItem(SUPERADMIN_KEY);
          localStorage.removeItem(MEMBERSHIPS_KEY);
          setToken(null);
          setStudent(null);
          setDefaultShop(null);
          setIsSuperAdmin(false);
          setMemberships([]);
          return;
        }
        const data = await res.json() as AuthMeResponse;
        const freshUser = data.user;
        if (freshUser) {
          setStudent(freshUser);
          localStorage.setItem(STUDENT_KEY, JSON.stringify(freshUser));
        }
        setDefaultShop(data.defaultShop ?? null);

        const adminFlag = Boolean(data.isSuperAdmin);
        setIsSuperAdmin(adminFlag);
        localStorage.setItem(SUPERADMIN_KEY, JSON.stringify(adminFlag));

        const mships = data.memberships ?? [];
        setMemberships(mships);
        localStorage.setItem(MEMBERSHIPS_KEY, JSON.stringify(mships));
      })
      .catch(() => {
        // Network error — fall back to cached student so app still works offline
        const s = localStorage.getItem(STUDENT_KEY);
        if (s) {
          try { setStudent(JSON.parse(s) as Student); } catch { /* ignore */ }
        }
      })
      .finally(() => setIsLoading(false));
  }, []);

  function login(
    newToken: string,
    newStudent: Student,
    adminFlag: boolean = false,
    shopMemberships: ShopMembership[] = [],
    newDefaultShop: DefaultShopInfo | null = null,
  ) {
    setToken(newToken);
    setStudent(newStudent);
    setDefaultShop(newDefaultShop);
    setIsSuperAdmin(adminFlag);
    setMemberships(shopMemberships);

    localStorage.setItem(TOKEN_KEY,       newToken);
    localStorage.setItem(STUDENT_KEY,     JSON.stringify(newStudent));
    localStorage.setItem(SUPERADMIN_KEY,  JSON.stringify(adminFlag));
    localStorage.setItem(MEMBERSHIPS_KEY, JSON.stringify(shopMemberships));
  }

  function updateStudent(updatedStudent: Student) {
    setStudent(updatedStudent);
    localStorage.setItem(STUDENT_KEY, JSON.stringify(updatedStudent));
  }

  function logout() {
    setToken(null);
    setStudent(null);
    setDefaultShop(null);
    setIsSuperAdmin(false);
    setMemberships([]);
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(STUDENT_KEY);
    localStorage.removeItem(SUPERADMIN_KEY);
    localStorage.removeItem(MEMBERSHIPS_KEY);
    localStorage.removeItem('campusprint_manager_slug');
    window.google?.accounts?.id?.disableAutoSelect();
  }

  return (
    <AuthContext.Provider value={{ token, student, defaultShop, isLoading, isSuperAdmin, memberships, login, updateStudent, setDefaultShop, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthCtx {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
