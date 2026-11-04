import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';

interface OverviewProps {
  slug: string;
  shopName: string;
  shopCode: string;
  paused: boolean;
  onTogglePaused: () => void;
}

interface OverviewStats {
  totalOrders: number;
  totalRevenue: number;
}

interface QueueOrder {
  id: string;
  token: string;
  status: string;
  studentName?: string;
  student_name?: string;
  totalPages?: number;
  total_pages?: number;
  printerDisplayName?: string;
  printer_display_name?: string;
  printerName?: string;
  printer_name?: string;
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

export default function ManagerOverview({
  slug,
  paused,
  onTogglePaused,
}: OverviewProps) {
  const [stats, setStats] = useState<OverviewStats>({ totalOrders: 0, totalRevenue: 0 });
  const [pendingPaymentsCount, setPendingPaymentsCount] = useState<number>(0);
  const [needsReviewCount, setNeedsReviewCount] = useState<number>(0);
  const [inProgressOrders, setInProgressOrders] = useState<QueueOrder[]>([]);
  const [printers, setPrinters] = useState<PrinterItem[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchData = useCallback(async () => {
    if (!slug) return;
    try {
      const [statsRes, queueRes, paymentsRes, printersRes] = await Promise.allSettled([
        api.get<OverviewStats>(`/api/shops/${slug}/stats`),
        api.get<{ active: QueueOrder[] }>(`/api/shops/${slug}/queue`),
        api.get<{ counts: { pending: number } }>(`/api/shops/${slug}/payments?tab=pending`),
        api.get<{ printers: PrinterItem[] }>(`/api/shops/${slug}/printers`),
      ]);

      if (statsRes.status === 'fulfilled') {
        setStats({
          totalOrders: statsRes.value?.totalOrders ?? 0,
          totalRevenue: Number(statsRes.value?.totalRevenue ?? 0),
        });
      }

      if (queueRes.status === 'fulfilled') {
        const active = queueRes.value?.active ?? [];
        const reviews = active.filter(o => o.status === 'NEEDS_REVIEW');
        setNeedsReviewCount(reviews.length);

        const inProg = active.filter(o => o.status === 'PRINTING' || o.status === 'READY');
        setInProgressOrders(inProg);
      }

      if (paymentsRes.status === 'fulfilled') {
        setPendingPaymentsCount(paymentsRes.value?.counts?.pending ?? 0);
      }

      if (printersRes.status === 'fulfilled') {
        setPrinters(printersRes.value?.printers ?? []);
      }
    } catch {
      // ignore poll errors
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    fetchData();
    let timer: ReturnType<typeof setInterval> | null = setInterval(fetchData, 15000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        fetchData();
        if (!timer) timer = setInterval(fetchData, 15000);
      } else {
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      if (timer) clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [fetchData]);

  if (loading) {
    return (
      <div>
        <h1 className="mgr-page-title">Overview</h1>
        <div className="mgr-card" style={{ textAlign: 'center', padding: '36px', color: '#94a3b8' }}>
          Loading shop overview…
        </div>
      </div>
    );
  }

  const hasAttention = pendingPaymentsCount > 0 || needsReviewCount > 0;

  return (
    <div>
      <h1 className="mgr-page-title">Overview</h1>

      {/* 1. Closed Banner */}
      {paused && (
        <div className="mgr-closed-banner">
          <div className="mgr-closed-text">
            Shop is <strong>CLOSED</strong>. Students can't place orders.
          </div>
          <button className="mgr-btn mgr-btn-primary" onClick={onTogglePaused}>
            Reopen
          </button>
        </div>
      )}

      {/* 2. Needs Attention Card */}
      <div className="mgr-card mgr-attention-card">
        <h3 className="mgr-attention-title">Needs attention</h3>
        {hasAttention ? (
          <div>
            {pendingPaymentsCount > 0 && (
              <div className="mgr-attention-row">
                <div className="mgr-attention-text">
                  <strong>{pendingPaymentsCount} payment{pendingPaymentsCount > 1 ? 's' : ''}</strong> waiting for verification
                </div>
                <Link to="/manager/payments" className="mgr-btn mgr-btn-primary mgr-btn-sm">
                  Go to Payments &rarr;
                </Link>
              </div>
            )}
            {needsReviewCount > 0 && (
              <div className="mgr-attention-row">
                <div className="mgr-attention-text">
                  <strong>{needsReviewCount} order{needsReviewCount > 1 ? 's' : ''}</strong> need{needsReviewCount === 1 ? 's' : ''} review
                </div>
                <Link to="/manager/queue" className="mgr-btn mgr-btn-primary mgr-btn-sm">
                  Go to Queue &rarr;
                </Link>
              </div>
            )}
          </div>
        ) : (
          <div className="mgr-all-clear">
            <span style={{ fontSize: 20, marginRight: 8 }}>&#x2714;</span> All clear
          </div>
        )}
      </div>

      {/* 3. Printers Status Block */}
      <div className="mgr-card">
        <div className="mgr-card-header">
          <h3 className="mgr-card-title">Printers</h3>
          <Link to="/manager/printers" className="mgr-card-link">
            Manage printers &rarr;
          </Link>
        </div>

        {printers.length === 0 ? (
          <div className="mgr-printer-card offline" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px' }}>
            <span style={{ color: '#c2410c', fontWeight: 500, fontSize: 14 }}>
              No printer connected. Students can't print.
            </span>
            <Link to="/manager/printers" className="mgr-btn mgr-btn-sm mgr-btn-ghost">
              Fix
            </Link>
          </div>
        ) : (
          <div className="mgr-printer-cards">
            {printers.map(p => {
              const liveStatus = p.liveStatus || p.live_status || 'not_connected';
              const isOffline = liveStatus === 'offline' || liveStatus === 'not_connected';
              const name = p.displayNameCustom || p.display_name_custom || p.displayName || p.display_name || p.name;
              const qCount = p.queueCount ?? p.queue_count ?? 0;

              return (
                <div key={p.id} className={`mgr-printer-card ${isOffline ? 'offline' : ''}`}>
                  <div className="mgr-printer-card-name">{name}</div>
                  <div className="mgr-printer-card-status">
                    <span className={`mgr-status-dot ${isOffline ? 'offline' : liveStatus === 'printing' ? 'online' : 'online'}`} />
                    {isOffline ? (
                      <span>Offline</span>
                    ) : liveStatus === 'printing' ? (
                      <span>Printing · Queue: {qCount}</span>
                    ) : qCount > 0 ? (
                      <span>Online · Queue: {qCount} jobs</span>
                    ) : (
                      <span>Online · Idle</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 4. In Progress Block */}
      <div className="mgr-card">
        <div className="mgr-card-header">
          <h3 className="mgr-card-title">In progress</h3>
          <Link to="/manager/queue" className="mgr-card-link">
            Open Queue &rarr;
          </Link>
        </div>

        {inProgressOrders.length === 0 ? (
          <div style={{ color: '#94a3b8', fontSize: 13, padding: '12px 0' }}>
            No jobs currently printing or ready for collection.
          </div>
        ) : (
          <div>
            {inProgressOrders.map(order => {
              const studentName = order.studentName || order.student_name || 'Student';
              const pages = order.totalPages ?? order.total_pages ?? 0;
              const printer = order.printerDisplayName || order.printer_display_name || order.printerName || order.printer_name || '';

              return (
                <div key={order.id} className="mgr-inprogress-row">
                  <div>
                    <span style={{ fontWeight: 700, marginRight: 8, color: '#1e293b' }}>#{order.token}</span>
                    <span style={{ color: '#64748b' }}>&middot; {studentName} &middot; {pages} pgs {printer ? `· ${printer}` : ''}</span>
                  </div>
                  <div>
                    <span className={`mgr-status-chip ${order.status}`}>
                      {order.status}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 5. Today's Totals (Revenue and Orders) */}
      <div className="mgr-stat-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div className="mgr-stat-box">
          <div className="mgr-stat-lbl">Revenue today</div>
          <div className="mgr-stat-val">&#8377; {stats.totalRevenue.toLocaleString('en-IN')}</div>
        </div>
        <div className="mgr-stat-box">
          <div className="mgr-stat-lbl">Orders today</div>
          <div className="mgr-stat-val">{stats.totalOrders}</div>
        </div>
      </div>
    </div>
  );
}
