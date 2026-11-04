import { useState, useEffect, useCallback } from 'react';
import { api } from '../../api';

// ─── Types ────────────────────────────────────────────────────────────────────
interface PaymentRow {
  order_id:         string;
  token:            string;
  price:            number | string;
  payment_provider: string | null;
  created_at:       string;
  student_name:     string;
  student_phone:    string | null;
  total_pages:      number | null;
  requires_color:   boolean | null;
  sides:            string | null;
  // camelCase variants
  orderId?:         string;
  studentName?:     string;
  studentPhone?:    string | null;
  paymentProvider?: string | null;
  createdAt?:       string;
  totalPages?:      number | null;
  requiresColor?:   boolean | null;
}

const METHOD_LABEL: Record<string, string> = {
  direct_upi:  'Direct UPI',
  pay_on_desk: 'Pay on Desk',
  gateway:     'Online Gateway',
};

const METHOD_HINT: Record<string, string> = {
  direct_upi:  'Check your UPI app',
  pay_on_desk: 'Collect cash first',
  gateway:     'Verified automatically',
};

// ─── Helpers ──────────────────────────────────────────────────────────────────
function waitingTime(iso: string) {
  const mins = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 1)  return 'just now';
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

function orderSummary(row: Record<string, any>): string {
  const pages = row.totalPages ?? row.total_pages ?? '?';
  const color = (row.requiresColor ?? row.requires_color) ? 'Color' : 'B&W';
  const sides = row.sides === 'double' ? 'Double-sided' : 'Single-sided';
  return `${pages} pages · ${color} · ${sides}`;
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function ManagerPayments({ slug }: { slug: string }) {
  const [tab,     setTab]     = useState<'pending' | 'paid' | 'cancelled'>('pending');
  const [rows,    setRows]    = useState<PaymentRow[]>([]);
  const [counts,  setCounts]  = useState({ pending: 0, paid: 0, cancelled: 0 });
  const [loading, setLoading] = useState(true);
  const [acting,  setActing]  = useState<string | null>(null); // order_id being acted on

  const fetchTab = useCallback(async (t: typeof tab) => {
    if (!slug) return;
    try {
      const res = await api.get<{
        tab: string;
        counts: { pending: number; paid: number; cancelled: number };
        rows: PaymentRow[];
      }>(`/api/shops/${slug}/payments?tab=${t}`);
      setRows(res.rows ?? []);
      setCounts(res.counts ?? { pending: 0, paid: 0, cancelled: 0 });
    } catch (err) {
      console.error('ManagerPayments fetch error:', err);
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    if (!slug) return;
    setLoading(true);
    fetchTab(tab);
    const id = setInterval(() => fetchTab(tab), 15_000);
    return () => clearInterval(id);
  }, [slug, tab, fetchTab]);

  // ── Actions ──────────────────────────────────────────────────────────────
  async function confirmPayment(orderId: string) {
    setActing(orderId);
    try {
      await api.post(`/api/shops/${slug}/orders/${orderId}/confirm-payment`, {});
      await fetchTab(tab);
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setActing(null);
    }
  }

  async function cancelOrder(orderId: string) {
    if (!window.confirm('Cancel this order?')) return;
    setActing(orderId);
    try {
      await api.post(`/api/shops/${slug}/orders/${orderId}/reject-payment`, {});
      await fetchTab(tab);
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setActing(null);
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div>
      <h2 className="mgr-page-title">Payments</h2>

      {/* Tab bar */}
      <div className="mgr-tab-bar">
        {(['pending', 'paid', 'cancelled'] as const).map(t => (
          <button
            key={t}
            className={`mgr-tab-btn${tab === t ? ' active' : ''}`}
            onClick={() => { setTab(t); setLoading(true); }}
          >
            {t.charAt(0).toUpperCase() + t.slice(1)}
            <span style={{ marginLeft: 6, opacity: 0.75 }}>({counts[t]})</span>
          </button>
        ))}
      </div>

      {loading && <div style={{ color: '#94a3b8', textAlign: 'center', padding: 40 }}>Loading…</div>}

      {/* ── PENDING tab ───────────────────────────────────────────────────── */}
      {!loading && tab === 'pending' && (
        <>
          {rows.length === 0 ? (
            <div className="mgr-empty-state">
              <div style={{ fontSize: 40 }}>✅</div>
              <div>No payments waiting for confirmation.</div>
            </div>
          ) : (
            <>
              {/* Desktop table */}
              <div className="mgr-desktop-only">
                <table className="mgr-table" style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th>Token</th>
                      <th>Student</th>
                      <th>Order</th>
                      <th>Method</th>
                      <th>Amount</th>
                      <th>Waiting</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(raw => {
                      const o = raw as Record<string, any>;
                      const orderId = o.orderId || o.order_id;
                      const name    = o.studentName || o.student_name || 'Student';
                      const phone   = o.studentPhone || o.student_phone;
                      const prov    = o.paymentProvider || o.payment_provider || '';
                      const at      = o.createdAt || o.created_at;
                      const price   = Number(o.price ?? 0);
                      const busy    = acting === orderId;
                      return (
                        <tr key={orderId} style={{ background: '#fffbeb' }}>
                          <td><strong style={{ fontSize: 15 }}>{o.token}</strong></td>
                          <td>
                            <div style={{ fontWeight: 600 }}>{name}</div>
                            {phone && (
                              <a href={`tel:${phone}`} style={{ color: '#6366f1', fontSize: 13 }}>{phone}</a>
                            )}
                          </td>
                          <td style={{ fontSize: 13, color: '#475569' }}>{orderSummary(o)}</td>
                          <td>
                            <div style={{ fontWeight: 600, fontSize: 13 }}>{METHOD_LABEL[prov] ?? prov}</div>
                            <div style={{ fontSize: 12, color: '#94a3b8' }}>{METHOD_HINT[prov] ?? ''}</div>
                          </td>
                          <td>
                            <span style={{ fontSize: 18, fontWeight: 700, color: '#065f46' }}>
                              ₹{price.toFixed(2)}
                            </span>
                          </td>
                          <td style={{ fontSize: 13, color: '#64748b' }}>{waitingTime(at)}</td>
                          <td>
                            <div style={{ display: 'flex', gap: 6, flexDirection: 'column' }}>
                              <button
                                className="mgr-btn mgr-btn-success mgr-btn-sm"
                                disabled={busy}
                                onClick={() => confirmPayment(orderId)}
                              >
                                {busy ? 'Confirming…' : 'Confirm'}
                              </button>
                              <button
                                className="mgr-btn mgr-btn-danger mgr-btn-sm"
                                disabled={busy}
                                onClick={() => cancelOrder(orderId)}
                              >
                                Cancel
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile cards */}
              <div className="mgr-mobile-only">
                {rows.map(raw => {
                  const o = raw as Record<string, any>;
                  const orderId = o.orderId || o.order_id;
                  const name    = o.studentName || o.student_name || 'Student';
                  const phone   = o.studentPhone || o.student_phone;
                  const prov    = o.paymentProvider || o.payment_provider || '';
                  const at      = o.createdAt || o.created_at;
                  const price   = Number(o.price ?? 0);
                  const busy    = acting === orderId;
                  return (
                    <div key={orderId} className="mgr-mobile-card needs-action" style={{ marginBottom: 12 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 }}>
                        <strong style={{ fontSize: 17 }}>{o.token}</strong>
                        <span style={{ fontSize: 20, fontWeight: 700, color: '#065f46' }}>₹{price.toFixed(2)}</span>
                      </div>
                      <div style={{ fontWeight: 600 }}>{name}</div>
                      {phone && <a href={`tel:${phone}`} style={{ color: '#6366f1', fontSize: 13 }}>{phone}</a>}
                      <div style={{ fontSize: 13, color: '#475569', marginTop: 4 }}>{orderSummary(o)}</div>
                      <div style={{ fontSize: 13, marginTop: 4 }}>
                        <strong>{METHOD_LABEL[prov] ?? prov}</strong>
                        <span style={{ color: '#94a3b8', marginLeft: 6 }}>{METHOD_HINT[prov] ?? ''}</span>
                      </div>
                      <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>Waiting: {waitingTime(at)}</div>
                      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                        <button
                          className="mgr-btn mgr-btn-success mgr-btn-sm"
                          style={{ flex: 1 }}
                          disabled={busy}
                          onClick={() => confirmPayment(orderId)}
                        >
                          {busy ? 'Confirming…' : 'Confirm Payment'}
                        </button>
                        <button
                          className="mgr-btn mgr-btn-danger mgr-btn-sm"
                          style={{ flex: 1 }}
                          disabled={busy}
                          onClick={() => cancelOrder(orderId)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}

      {/* ── PAID / CANCELLED tabs ─────────────────────────────────────────── */}
      {!loading && (tab === 'paid' || tab === 'cancelled') && (
        <>
          {rows.length === 0 ? (
            <div className="mgr-empty-state">
              <div style={{ fontSize: 36 }}>📋</div>
              <div>No {tab} payments yet.</div>
            </div>
          ) : (
            <>
              {/* Desktop */}
              <div className="mgr-desktop-only">
                <table className="mgr-table" style={{ width: '100%' }}>
                  <thead>
                    <tr>
                      <th>Token</th>
                      <th>Student</th>
                      <th>Method</th>
                      <th>Amount</th>
                      <th>Status</th>
                      <th>Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(raw => {
                      const o = raw as Record<string, any>;
                      const orderId = o.orderId || o.order_id;
                      const name    = o.studentName || o.student_name || 'Student';
                      const phone   = o.studentPhone || o.student_phone;
                      const prov    = o.paymentProvider || o.payment_provider || '';
                      const at      = o.createdAt || o.created_at;
                      const price   = Number(o.price ?? 0);
                      return (
                        <tr key={orderId}>
                          <td><strong>{o.token}</strong></td>
                          <td>
                            <div style={{ fontWeight: 600 }}>{name}</div>
                            {phone && <a href={`tel:${phone}`} style={{ color: '#6366f1', fontSize: 13 }}>{phone}</a>}
                          </td>
                          <td style={{ fontSize: 13 }}>{METHOD_LABEL[prov] ?? prov}</td>
                          <td>₹{price.toFixed(2)}</td>
                          <td>
                            <span style={{
                              color: tab === 'cancelled' ? '#ef4444' : '#10b981',
                              fontWeight: 600, fontSize: 13,
                            }}>
                              {tab === 'cancelled' ? 'Cancelled' : 'Confirmed'}
                            </span>
                          </td>
                          <td style={{ color: '#94a3b8', fontSize: 13 }}>{waitingTime(at)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile */}
              <div className="mgr-mobile-only">
                {rows.map(raw => {
                  const o = raw as Record<string, any>;
                  const orderId = o.orderId || o.order_id;
                  const name    = o.studentName || o.student_name || 'Student';
                  const phone   = o.studentPhone || o.student_phone;
                  const prov    = o.paymentProvider || o.payment_provider || '';
                  const at      = o.createdAt || o.created_at;
                  const price   = Number(o.price ?? 0);
                  return (
                    <div key={orderId} className="mgr-mobile-card" style={{ marginBottom: 10 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <strong>{o.token}</strong>
                        <span>₹{price.toFixed(2)}</span>
                      </div>
                      <div>{name}</div>
                      {phone && <a href={`tel:${phone}`} style={{ color: '#6366f1', fontSize: 13 }}>{phone}</a>}
                      <div style={{ fontSize: 13, color: '#64748b' }}>{METHOD_LABEL[prov] ?? prov} · {waitingTime(at)}</div>
                      <div style={{
                        color: tab === 'cancelled' ? '#ef4444' : '#10b981',
                        fontWeight: 600, fontSize: 13, marginTop: 4,
                      }}>
                        {tab === 'cancelled' ? 'Cancelled' : 'Confirmed'}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
