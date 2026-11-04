import { useState, useEffect, useCallback, useRef } from 'react';
import { api, type UploadedFile, type Order } from '../api';

export interface FileOptions {
  color: 'bw' | 'color';
  duplex: 'single' | 'double';
  orientation: 'portrait' | 'landscape';
  copies: number;
}

export interface FileBreakdown {
  filename: string;
  pages: number;
  color: 'bw' | 'color';
  duplex?: 'single' | 'double';
  sides?: 'single' | 'double';
  copies: number;
  ratePerPage: number;
  lineTotal: number;
  matchedRule?: string | null;
}

export interface QuoteData {
  orderId: string;
  pricing: {
    files: FileBreakdown[];
    totalPages: number;
    totalPrice: number;
    currency: string;
  };
  waitMinutes: number;
  availablePrinters: string[];
  requiresColor: boolean;
  requiresDuplex: boolean;
}

export function defaultOptions(f: UploadedFile): FileOptions {
  return {
    color: f.color ?? 'bw',
    duplex: f.duplex ?? 'single',
    orientation: f.orientation ?? 'portrait',
    copies: f.copies ?? 1,
  };
}

export function usePrintOrderFlow(orderId: string, initialFiles?: UploadedFile[]) {
  const [order, setOrder] = useState<Order | null>(null);
  const [files, setFiles] = useState<UploadedFile[]>(initialFiles || []);
  const [options, setOptions] = useState<Record<string, FileOptions>>(() => {
    const map: Record<string, FileOptions> = {};
    if (initialFiles) {
      for (const f of initialFiles) map[f.id] = defaultOptions(f);
    }
    return map;
  });
  const [quote, setQuote] = useState<QuoteData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingQuote, setLoadingQuote] = useState(false);
  const [error, setError] = useState('');

  const debounceTimerRef = useRef<number | null>(null);

  // Load Order and Files if not initially provided
  useEffect(() => {
    let mounted = true;
    if (!orderId) return;

    if (initialFiles && initialFiles.length > 0) {
      setFiles(initialFiles);
      setLoading(false);
      // Fetch initial quote
      fetchQuote();
      return;
    }

    setLoading(true);
    api.get<{ order: Order; files: UploadedFile[] }>(`/api/orders/${orderId}`)
      .then((res) => {
        if (!mounted) return;
        setOrder(res.order);
        setFiles(res.files || []);
        const initOpts: Record<string, FileOptions> = {};
        for (const f of res.files || []) {
          initOpts[f.id] = defaultOptions(f);
        }
        setOptions(initOpts);
        setLoading(false);
      })
      .catch((e) => {
        if (!mounted) return;
        setError(e.message || 'Could not load order details');
        setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, [orderId]);

  const fetchQuote = useCallback(async () => {
    if (!orderId) return;
    setLoadingQuote(true);
    try {
      const q = await api.get<QuoteData>(`/api/orders/${orderId}/quote`);
      setQuote(q);
      setError('');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Could not fetch quote');
    } finally {
      setLoadingQuote(false);
    }
  }, [orderId]);

  // Initial quote fetch once files are loaded
  useEffect(() => {
    if (files.length > 0) {
      fetchQuote();
    }
  }, [files.length, fetchQuote]);

  // Update a single file's option and sync to server + update quote
  const updateFileOption = useCallback(
    <K extends keyof FileOptions>(fileId: string, key: K, value: FileOptions[K]) => {
      setOptions((prev) => {
        const current = prev[fileId] || {
          color: 'bw',
          duplex: 'single',
          orientation: 'portrait',
          copies: 1,
        };
        const updated = { ...current, [key]: value };

        // Save to backend and refresh quote (debounced)
        if (debounceTimerRef.current) {
          window.clearTimeout(debounceTimerRef.current);
        }

        debounceTimerRef.current = window.setTimeout(async () => {
          try {
            await api.put(`/api/orders/${orderId}/files/${fileId}`, {
              [key]: value,
            });
            await fetchQuote();
          } catch {
            // Failed update
          }
        }, 200);

        return { ...prev, [fileId]: updated };
      });
    },
    [orderId, fetchQuote]
  );

  // Apply one file's options to all other files
  const applyToAllFiles = useCallback(
    async (sourceOptions: FileOptions) => {
      const newMap: Record<string, FileOptions> = {};
      for (const f of files) {
        newMap[f.id] = { ...sourceOptions };
      }
      setOptions(newMap);
      setLoadingQuote(true);

      try {
        await Promise.all(
          files.map((f) =>
            api.put(`/api/orders/${orderId}/files/${f.id}`, sourceOptions)
          )
        );
        await fetchQuote();
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : 'Failed to update options for all files');
      } finally {
        setLoadingQuote(false);
      }
    },
    [files, orderId, fetchQuote]
  );

  return {
    order,
    files,
    options,
    quote,
    loading,
    loadingQuote,
    error,
    updateFileOption,
    applyToAllFiles,
    fetchQuote,
    setError,
  };
}
