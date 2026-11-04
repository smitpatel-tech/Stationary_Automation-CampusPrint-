import { useState, useEffect, useCallback } from 'react';
import { api } from '../../api';

interface QueueOrder {
  id: string;
  token: string;
  status: string;
  price: number | string;
  createdAt?: string;
  created_at?: string;
  ageMinutes?: number;
  age_minutes?: number;
  studentName?: string;
  student_name?: string;
  studentPhone?: string;
  student_phone?: string;
  printerName?: string;
  printer_name?: string;
  printerDisplayName?: string;
  printer_display_name?: string;
  claimedByPrinterId?: string;
  claimed_by_printer_id?: string;
  requiresColor?: boolean;
  requires_color?: boolean;
  requiresDuplex?: boolean;
  requires_duplex?: boolean;
  totalPages?: number;
  total_pages?: number;
  cancelReason?: string;
  cancel_reason?: string;
}

interface PrinterItem {
  id: string;
  name: string;
  displayName?: string;
  displayNameCustom?: string;
  display_name?: string;
  display_name_custom?: string;
  liveStatus?: string;
  live_status?: string;
  queueCount?: number;
  queue_count?: number;
}

type FilterTab = 'all' | 'needs_review' | 'printing' | 'ready';
type ViewMode = 'list' | 'by_printer';

export default function ManagerDashboard({ slug }: { slug: string }) {
  const [orders, setOrders] = useState<QueueOrder[]>([]);
  const [printers, setPrinters] = useState<PrinterItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [selectedOrder, setSelectedOrder] = useState<QueueOrder | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState('');

  const fetchQueue = useCallback(async () => {
    if (!slug) return;
    try {
      const [queueRes, printersRes] = await Promise.allSettled([
        api.get<{ active: QueueOrder[] }>(`/api/shops/${slug}/queue`),
        api.get<{ printers: PrinterItem[] }>(`/api/shops/${slug}/printers`),
      ]);

      if (queueRes.status === 'fulfilled') {
        const active = queueRes.value.active ?? [];
        // Strictly exclude DRAFT orders per global rules
        const nonDraft = active.filter(o => o.status !== 'DRAFT');
        setOrders(nonDraft);
      }

      if (printersRes.status === 'fulfilled') {
        setPrinters(printersRes.value.printers ?? []);
      }
    } catch (err) {
      console.error('Queue poll error:', err);
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    fetchQueue();
    let interval: ReturnType<typeof setInterval> | null = setInterval(fetchQueue, 5000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        fetchQueue();
        if (!interval) interval = setInterval(fetchQueue, 5000);
      } else {
        if (interval) {
          clearInterval(interval);
          interval = null;
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      if (interval) clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [fetchQueue]);

  // Actions on NEEDS_REVIEW orders
  const handleReenqueue = async (orderId: string) => {
    setBusy(orderId);
    setActionErr('');
    try {
      await api.post(`/api/shops/${slug}/orders/${orderId}/reenqueue`);
      setSelectedOrder(null);
      await fetchQueue();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Re-enqueue failed');
    } finally {
      setBusy(null);
    }
  };

  const handleCancel = async (orderId: string) => {
    if (!window.confirm('Cancel this order?')) return;
    setBusy(orderId);
    setActionErr('');
    try {
      await api.post(`/api/shops/${slug}/orders/${orderId}/cancel`, {
        reason: 'Cancelled by manager via queue review',
      });
      setSelectedOrder(null);
      await fetchQueue();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Cancel failed');
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return (
      <div>
        <h1 className="mgr-page-title">Queue</h1>
        <div className="mgr-card" style={{ textAlign: 'center', padding: '36px', color: '#94a3b8' }}>
          Loading queue…
        </div>
      </div>
    );
  }

  // Filter counts
  const countAll = orders.length;
  const countReview = orders.filter(o => o.status === 'NEEDS_REVIEW').length;
  const countPrinting = orders.filter(o => o.status === 'PRINTING').length;
  const countReady = orders.filter(o => o.status === 'READY').length;

  // Filter displayed orders
  let filteredOrders = orders.filter(o => {
    if (filter === 'needs_review') return o.status === 'NEEDS_REVIEW';
    if (filter === 'printing') return o.status === 'PRINTING';
    if (filter === 'ready') return o.status === 'READY';
    return true;
  });

  // Sort: NEEDS_REVIEW orders first, then by age/creation
  filteredOrders.sort((a, b) => {
    if (a.status === 'NEEDS_REVIEW' && b.status !== 'NEEDS_REVIEW') return -1;
    if (b.status === 'NEEDS_REVIEW' && a.status !== 'NEEDS_REVIEW') return 1;
    const aTime = new Date(a.createdAt || a.created_at || 0).getTime();
    const bTime = new Date(b.createdAt || b.created_at || 0).getTime();
    return aTime - bTime;
  });

  const getOptionsStr = (o: QueueOrder) => {
    const isColor = Boolean(o.requiresColor ?? o.requires_color);
    const isDuplex = Boolean(o.requiresDuplex ?? o.requires_duplex);
    return `${isColor ? 'Color' : 'B&W'} · ${isDuplex ? 'Double' : 'Single'}`;
  };

  const getAgeStr = (o: QueueOrder) => {
    if (o.age_minutes !== undefined) return `${o.age_minutes}m`;
    if (o.ageMinutes !== undefined) return `${o.ageMinutes}m`;
    const created = new Date(o.createdAt || o.created_at || '').getTime();
    if (!created) return '0m';
    const mins = Math.max(0, Math.floor((Date.now() - created) / 60000));
    return `${mins}m`;
  };

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
        <h1 className="mgr-page-title" style={{ margin: 0 }}>Queue</h1>

        {/* View Mode Switcher (Desktop only) */}
        <div className="mgr-desktop-only" style={{ display: 'flex', border: '1.5px solid #e2e8f0', borderRadius: 8, overflow: 'hidden' }}>
          <button
            onClick={() => setViewMode('list')}
            style={{
              padding: '6px 14px',
              border: 'none',
              background: viewMode === 'list' ? '#1e293b' : '#fff',
              color: viewMode === 'list' ? '#fff' : '#64748b',
              fontWeight: 600,
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            List
          </button>
          <button
            onClick={() => setViewMode('by_printer')}
            style={{
              padding: '6px 14px',
              border: 'none',
              background: viewMode === 'by_printer' ? '#1e293b' : '#fff',
              color: viewMode === 'by_printer' ? '#fff' : '#64748b',
              fontWeight: 600,
              fontSize: 13,
              cursor: 'pointer',
            }}
          >
            By printer
          </button>
        </div>
      </div>

      {actionErr && (
        <div className="mgr-closed-banner" style={{ marginBottom: 16 }}>
          <div className="mgr-closed-text">⚠️ {actionErr}</div>
          <button className="mgr-btn mgr-btn-sm mgr-btn-ghost" onClick={() => setActionErr('')}>
            Dismiss
          </button>
        </div>
      )}

      {/* Filter Tabs Bar */}
      <div className="mgr-filter-bar">
        <button
          className={`mgr-filter-btn ${filter === 'all' ? 'active' : ''}`}
          onClick={() => setFilter('all')}
        >
          All ({countAll})
        </button>
        <button
          className={`mgr-filter-btn ${filter === 'needs_review' ? 'active' : ''}`}
          onClick={() => setFilter('needs_review')}
        >
          Needs review ({countReview})
        </button>
        <button
          className={`mgr-filter-btn ${filter === 'printing' ? 'active' : ''}`}
          onClick={() => setFilter('printing')}
        >
          Printing ({countPrinting})
        </button>
        <button
          className={`mgr-filter-btn ${filter === 'ready' ? 'active' : ''}`}
          onClick={() => setFilter('ready')}
        >
          Ready ({countReady})
        </button>

        <span className="mgr-filter-note mgr-desktop-only">Drafts are hidden</span>
      </div>

      {/* ── View 1: List View ─────────────────────────────────────────────── */}
      {viewMode === 'list' && (
        <>
          {/* Desktop Table View */}
          <div className="mgr-card mgr-desktop-only" style={{ padding: 0, overflow: 'hidden' }}>
            <table className="mgr-table">
              <thead>
                <tr>
                  <th>Token</th>
                  <th>Student</th>
                  <th>Pages</th>
                  <th>Options</th>
                  <th>Price</th>
                  <th>Status</th>
                  <th>Printer</th>
                  <th>Age</th>
                  <th style={{ textAlign: 'right' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredOrders.length === 0 ? (
                  <tr>
                    <td colSpan={9}>
                      <div className="mgr-empty-state">
                        <div className="check">✔</div>
                        <div>No active orders</div>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredOrders.map(o => {
                    const isNR = o.status === 'NEEDS_REVIEW';
                    const name = o.studentName || o.student_name || 'Student';
                    const phone = o.studentPhone || o.student_phone || '—';
                    const pages = o.totalPages ?? o.total_pages ?? 0;
                    const printer = o.printerDisplayName || o.printer_display_name || o.printerName || o.printer_name || '—';

                    return (
                      <tr key={o.id} className={isNR ? 'needs-action' : ''}>
                        <td>
                          <strong style={{ color: '#1e293b' }}>#{o.token}</strong>
                        </td>
                        <td>
                          <div style={{ fontWeight: 600, color: '#1e293b' }}>{name}</div>
                          <div style={{ fontSize: 12, color: '#64748b' }}>{phone}</div>
                        </td>
                        <td>{pages}</td>
                        <td>{getOptionsStr(o)}</td>
                        <td style={{ fontWeight: 600 }}>₹{Number(o.price || 0).toFixed(2)}</td>
                        <td>
                          <span className={`mgr-status-chip ${o.status}`}>
                            {o.status.replace('_', ' ')}
                          </span>
                        </td>
                        <td>{printer}</td>
                        <td>{getAgeStr(o)}</td>
                        <td style={{ textAlign: 'right' }}>
                          {isNR ? (
                            <button
                              className="mgr-btn mgr-btn-primary mgr-btn-sm"
                              onClick={() => setSelectedOrder(o)}
                            >
                              Review
                            </button>
                          ) : (
                            <span style={{ color: '#94a3b8' }}>—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards View */}
          <div className="mgr-mobile-only">
            {filteredOrders.length === 0 ? (
              <div className="mgr-card mgr-empty-state">
                <div className="check">✔</div>
                <div>No active orders</div>
              </div>
            ) : (
              filteredOrders.map(o => {
                const isNR = o.status === 'NEEDS_REVIEW';
                const name = o.studentName || o.student_name || 'Student';
                const phone = o.studentPhone || o.student_phone || '—';
                const pages = o.totalPages ?? o.total_pages ?? 0;
                const printer = o.printerDisplayName || o.printer_display_name || o.printerName || o.printer_name || '';

                return (
                  <div key={o.id} className={`mgr-mobile-card ${isNR ? 'needs-action' : ''}`}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 4 }}>
                      <div style={{ fontWeight: 700, fontSize: 15, color: '#1e293b' }}>
                        #{o.token} &middot; {name}
                      </div>
                      <span className={`mgr-status-chip ${o.status}`}>
                        {o.status.replace('_', ' ')}
                      </span>
                    </div>

                    <div style={{ fontSize: 13, color: '#64748b', marginBottom: 6 }}>
                      {phone}
                    </div>

                    <div style={{ fontSize: 12, color: '#475569', marginBottom: 10 }}>
                      {pages} pgs &middot; {getOptionsStr(o)} &middot; ₹{Number(o.price || 0).toFixed(2)}
                      {printer ? ` · ${printer}` : ''} &middot; {getAgeStr(o)}
                    </div>

                    {isNR && (
                      <button
                        className="mgr-btn mgr-btn-primary mgr-btn-sm"
                        onClick={() => setSelectedOrder(o)}
                      >
                        Review
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 12 }}>
            Rows needing action are tinted orange and sorted first. Other rows are read-only. Payments are handled in the Payments tab.
          </div>
        </>
      )}

      {/* ── View 2: By Printer View (Desktop) ─────────────────────────────── */}
      {viewMode === 'by_printer' && (
        <div className="mgr-printer-board">
          {/* Leading Column: Needs Review */}
          <div className="mgr-printer-col needs-review">
            <div className="mgr-printer-col-header" style={{ color: '#c2410c' }}>
              Needs review
            </div>
            <div className="mgr-printer-col-sub">
              {countReview === 0 ? 'No orders needing review' : `${countReview} order(s) require action`}
            </div>

            {orders.filter(o => o.status === 'NEEDS_REVIEW').length === 0 ? (
              <div className="mgr-printer-card-empty">No orders</div>
            ) : (
              orders
                .filter(o => o.status === 'NEEDS_REVIEW')
                .map(o => (
                  <div key={o.id} className="mgr-mobile-card needs-action" style={{ padding: '12px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <strong style={{ color: '#1e293b' }}>#{o.token}</strong>
                      <span style={{ fontSize: 11, color: '#64748b' }}>{getAgeStr(o)}</span>
                    </div>
                    <div style={{ fontSize: 13, color: '#334155', marginBottom: 8 }}>
                      {o.studentName || o.student_name} &middot; {o.totalPages ?? o.total_pages ?? 0} pgs &middot; {getOptionsStr(o)}
                    </div>
                    <button
                      className="mgr-btn mgr-btn-primary mgr-btn-sm mgr-btn-full"
                      onClick={() => setSelectedOrder(o)}
                    >
                      Review
                    </button>
                  </div>
                ))
            )}
          </div>

          {/* Printer Columns */}
          {printers.map(p => {
            const liveStatus = p.liveStatus || p.live_status || 'not_connected';
            const isOffline = liveStatus === 'offline' || liveStatus === 'not_connected';
            const name = p.displayNameCustom || p.display_name_custom || p.displayName || p.display_name || p.name;
            const printerOrders = orders.filter(
              o => (o.claimedByPrinterId || o.claimed_by_printer_id) === p.id && o.status !== 'NEEDS_REVIEW'
            );

            return (
              <div key={p.id} className={`mgr-printer-col ${isOffline ? 'offline' : ''}`}>
                <div className="mgr-printer-col-header">
                  <span className={`mgr-status-dot ${isOffline ? 'offline' : 'online'}`} />
                  <span>{name}</span>
                </div>
                <div className="mgr-printer-col-sub">
                  {isOffline ? 'Offline · jobs can\'t print' : `Online · ${printerOrders.length} jobs`}
                </div>

                {printerOrders.length === 0 ? (
                  <div className="mgr-printer-card-empty">No jobs</div>
                ) : (
                  printerOrders.map(o => (
                    <div key={o.id} className="mgr-mobile-card" style={{ padding: '12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                        <strong style={{ color: '#1e293b' }}>#{o.token}</strong>
                        <span className={`mgr-status-chip ${o.status}`}>{o.status}</span>
                      </div>
                      <div style={{ fontSize: 13, color: '#334155' }}>
                        {o.studentName || o.student_name} &middot; {o.totalPages ?? o.total_pages ?? 0} pgs &middot; {getOptionsStr(o)}
                      </div>
                    </div>
                  ))
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* ── Review Order Modal ────────────────────────────────────────────── */}
      {selectedOrder && (
        <div className="mgr-modal-overlay" onClick={() => setSelectedOrder(null)}>
          <div className="mgr-modal" onClick={e => e.stopPropagation()}>
            <div className="mgr-modal-header">
              <h3 className="mgr-modal-title">Review Order #{selectedOrder.token}</h3>
              <button
                className="mgr-modal-close"
                onClick={() => setSelectedOrder(null)}
                aria-label="Close"
              >
                &times;
              </button>
            </div>

            <div className="mgr-modal-section">
              <div className="mgr-modal-label">Student</div>
              <div className="mgr-modal-value" style={{ fontWeight: 600 }}>
                {selectedOrder.studentName || selectedOrder.student_name}
              </div>
              <div style={{ fontSize: 13, color: '#64748b' }}>
                Phone: {selectedOrder.studentPhone || selectedOrder.student_phone || 'Not provided'}
              </div>
            </div>

            <div className="mgr-grid-2 mgr-modal-section">
              <div>
                <div className="mgr-modal-label">Pages & Options</div>
                <div className="mgr-modal-value">
                  {selectedOrder.totalPages ?? selectedOrder.total_pages ?? 0} pages &middot; {getOptionsStr(selectedOrder)}
                </div>
              </div>
              <div>
                <div className="mgr-modal-label">Amount</div>
                <div className="mgr-modal-value" style={{ fontWeight: 700 }}>
                  ₹{Number(selectedOrder.price || 0).toFixed(2)}
                </div>
              </div>
            </div>

            <div className="mgr-modal-section">
              <div className="mgr-modal-label">Assigned Printer</div>
              <div className="mgr-modal-value">
                {selectedOrder.printerDisplayName || selectedOrder.printer_display_name || selectedOrder.printerName || selectedOrder.printer_name || 'None'}
              </div>
            </div>

            <div className="mgr-modal-section">
              <div className="mgr-modal-label">Issue</div>
              <div style={{ fontSize: 13, color: '#b91c1c', background: '#fef2f2', border: '1px solid #fecaca', padding: '10px 12px', borderRadius: 6 }}>
                {selectedOrder.cancelReason || selectedOrder.cancel_reason || 'Printer reported an error or timed out during printing.'}
              </div>
            </div>

            <div className="mgr-modal-actions">
              <button
                className="mgr-btn mgr-btn-primary"
                disabled={busy === selectedOrder.id}
                onClick={() => handleReenqueue(selectedOrder.id)}
              >
                {busy === selectedOrder.id ? 'Re-enqueuing…' : 'Re-enqueue order'}
              </button>
              <button
                className="mgr-btn mgr-btn-danger"
                disabled={busy === selectedOrder.id}
                onClick={() => handleCancel(selectedOrder.id)}
              >
                Cancel order
              </button>
              <button
                className="mgr-btn mgr-btn-ghost"
                style={{ marginLeft: 'auto' }}
                onClick={() => setSelectedOrder(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
