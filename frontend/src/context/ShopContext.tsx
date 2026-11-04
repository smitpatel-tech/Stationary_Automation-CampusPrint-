/**
 * ShopContext — tracks which shop a student is currently working with.
 *
 * Persisted in client localStorage AND synced with the user's server profile:
 *   1. Checks client localStorage (`campusprint_student_shop`)
 *   2. If not found in client, falls back to `user.defaultShop` from server
 *   3. If neither has it, studentShop is null (lazy prompt on upload)
 *   4. When updated, saves to localStorage AND syncs to server via /api/students/default-shop
 */
import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react';
import { api } from '../api';
import { useAuth } from './AuthContext';

const STORAGE_KEY_SLUG = 'campusprint_student_shop';
const STORAGE_KEY_CODE = 'campusprint_student_shop_code';
const STORAGE_KEY_NAME = 'campusprint_student_shop_name';

interface ShopContextValue {
  /** The slug of the shop currently selected by the student, or null */
  studentShop:     string | null;
  /** 5-digit shop code (e.g. 10001), or null */
  studentShopCode: string | null;
  /** Shop display name, or null */
  studentShopName: string | null;
  /** Persist a new shop selection locally and to the server */
  setStudentShop:  (slug: string, code?: string, name?: string) => void;
  /** Clear the stored shop locally and on the server */
  clearStudentShop:() => void;
}

const ShopContext = createContext<ShopContextValue | null>(null);

export function ShopProvider({ children }: { children: ReactNode }) {
  const { defaultShop, setDefaultShop, token } = useAuth();

  const [studentShop, setStudentShopState] = useState<string | null>(
    () => localStorage.getItem(STORAGE_KEY_SLUG),
  );
  const [studentShopCode, setStudentShopCodeState] = useState<string | null>(
    () => localStorage.getItem(STORAGE_KEY_CODE),
  );
  const [studentShopName, setStudentShopNameState] = useState<string | null>(
    () => localStorage.getItem(STORAGE_KEY_NAME),
  );

  // Sync from server if client localStorage has no preference stored
  useEffect(() => {
    const local = localStorage.getItem(STORAGE_KEY_SLUG);
    if (!local && defaultShop) {
      localStorage.setItem(STORAGE_KEY_SLUG, defaultShop.slug);
      if (defaultShop.code) localStorage.setItem(STORAGE_KEY_CODE, defaultShop.code);
      if (defaultShop.name) localStorage.setItem(STORAGE_KEY_NAME, defaultShop.name);
      setStudentShopState(defaultShop.slug);
      setStudentShopCodeState(defaultShop.code ?? null);
      setStudentShopNameState(defaultShop.name ?? null);
    }
  }, [defaultShop]);

  // Sync local preference to server once authenticated
  useEffect(() => {
    if (!token) return;
    const local = localStorage.getItem(STORAGE_KEY_SLUG);
    if (local && (!defaultShop || defaultShop.slug !== local)) {
      api.post<{ ok: boolean; defaultShop: { id: string; slug: string; code: string; name: string } }>(
        '/api/students/default-shop',
        { shopSlug: local }
      ).then(res => {
        if (res.defaultShop) {
          setDefaultShop(res.defaultShop);
          if (res.defaultShop.code) {
            localStorage.setItem(STORAGE_KEY_CODE, res.defaultShop.code);
            setStudentShopCodeState(res.defaultShop.code);
          }
          if (res.defaultShop.name) {
            localStorage.setItem(STORAGE_KEY_NAME, res.defaultShop.name);
            setStudentShopNameState(res.defaultShop.name);
          }
        }
      }).catch(() => {/* non-fatal network error */});
    }
  }, [token, defaultShop, setDefaultShop]);

  const setStudentShop = useCallback((slug: string, code?: string, name?: string) => {
    localStorage.setItem(STORAGE_KEY_SLUG, slug);
    setStudentShopState(slug);

    if (code) {
      localStorage.setItem(STORAGE_KEY_CODE, code);
      setStudentShopCodeState(code);
    }
    if (name) {
      localStorage.setItem(STORAGE_KEY_NAME, name);
      setStudentShopNameState(name);
    }

    // Persist to server in the background if logged in
    if (token) {
      api.post<{ ok: boolean; defaultShop: { id: string; slug: string; code: string; name: string } }>(
        '/api/students/default-shop',
        { shopSlug: slug }
      ).then(res => {
        if (res.defaultShop) setDefaultShop(res.defaultShop);
      }).catch(() => {/* non-fatal network error */});
    }
  }, [token, setDefaultShop]);

  const clearStudentShop = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY_SLUG);
    localStorage.removeItem(STORAGE_KEY_CODE);
    localStorage.removeItem(STORAGE_KEY_NAME);
    setStudentShopState(null);
    setStudentShopCodeState(null);
    setStudentShopNameState(null);

    // Clear from server
    if (token) {
      api.post('/api/students/default-shop', { clear: true })
        .then(() => setDefaultShop(null))
        .catch(() => {});
    }
  }, [token, setDefaultShop]);

  return (
    <ShopContext.Provider value={{
      studentShop,
      studentShopCode,
      studentShopName,
      setStudentShop,
      clearStudentShop,
    }}>
      {children}
    </ShopContext.Provider>
  );
}

export function useShop(): ShopContextValue {
  const ctx = useContext(ShopContext);
  if (!ctx) throw new Error('useShop must be used inside <ShopProvider>');
  return ctx;
}
