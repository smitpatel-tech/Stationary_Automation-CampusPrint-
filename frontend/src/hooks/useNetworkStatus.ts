import { useState, useEffect, useCallback, useRef } from 'react';

export interface NetworkStatus {
  isOnline: boolean;
  isWeakConnection: boolean;
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  dismissWeakBanner: () => void;
  isWeakBannerDismissed: boolean;
  checkConnection: () => Promise<boolean>;
}

export function useNetworkStatus(): NetworkStatus {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isWeakConnection, setIsWeakConnection] = useState<boolean>(false);
  const [isWeakBannerDismissed, setIsWeakBannerDismissed] = useState<boolean>(false);
  const [effectiveType, setEffectiveType] = useState<string | undefined>(undefined);
  const [downlink, setDownlink] = useState<number | undefined>(undefined);
  const [rtt, setRtt] = useState<number | undefined>(undefined);

  const checkCountRef = useRef(0);

  // Lightweight check: ping endpoint or fast HEAD request
  const checkConnection = useCallback(async (): Promise<boolean> => {
    if (!navigator.onLine) {
      setIsOnline(false);
      return false;
    }
    const startTime = performance.now();
    try {
      // Ping the lightweight ping or health endpoint with cache busting
      const response = await fetch(`/api/push/vapid-public-key?_t=${Date.now()}`, {
        method: 'HEAD',
        cache: 'no-store',
      });
      const duration = performance.now() - startTime;
      const online = response.ok || response.status === 404 || response.status === 401; // server reached
      setIsOnline(online);

      // If duration exceeds 2500ms, mark connection as weak
      if (duration > 2500) {
        setIsWeakConnection(true);
      }
      return online;
    } catch {
      // Failed network request indicates offline
      setIsOnline(false);
      return false;
    }
  }, []);

  const updateNetworkInfo = useCallback(() => {
    const nav = navigator as unknown as {
      connection?: {
        effectiveType?: string;
        downlink?: number;
        rtt?: number;
        addEventListener?: (event: string, fn: () => void) => void;
        removeEventListener?: (event: string, fn: () => void) => void;
      };
    };

    const conn = nav.connection;
    if (conn) {
      setEffectiveType(conn.effectiveType);
      setDownlink(conn.downlink);
      setRtt(conn.rtt);

      // 2g, slow-2g or RTT > 1000ms or downlink < 0.5 Mbps is weak
      const isSlow =
        conn.effectiveType === 'slow-2g' ||
        conn.effectiveType === '2g' ||
        (conn.rtt !== undefined && conn.rtt > 1000) ||
        (conn.downlink !== undefined && conn.downlink < 0.5);

      setIsWeakConnection(isSlow);
    }
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      checkConnection();
    };

    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    // Initial check
    updateNetworkInfo();

    const nav = navigator as unknown as {
      connection?: {
        addEventListener?: (event: string, fn: () => void) => void;
        removeEventListener?: (event: string, fn: () => void) => void;
      };
    };

    nav.connection?.addEventListener?.('change', updateNetworkInfo);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      nav.connection?.removeEventListener?.('change', updateNetworkInfo);
    };
  }, [checkConnection, updateNetworkInfo]);

  const dismissWeakBanner = useCallback(() => {
    setIsWeakBannerDismissed(true);
  }, []);

  return {
    isOnline,
    isWeakConnection: isWeakConnection && !isWeakBannerDismissed,
    effectiveType,
    downlink,
    rtt,
    dismissWeakBanner,
    isWeakBannerDismissed,
    checkConnection,
  };
}
