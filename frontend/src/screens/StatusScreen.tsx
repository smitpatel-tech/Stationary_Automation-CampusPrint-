import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { ArrowLeft, Clock, CheckCircle2, AlertTriangle, ExternalLink, Printer } from 'lucide-react';
import { api, type Order } from '../api';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { StatusBadge } from '../components/ui/StatusBadge';
import { LoadingScreen } from '../components/ui/LoadingScreen';

interface OrderFull extends Order {
  queuePosition: number;
}

interface OrderResponse {
  order: OrderFull;
}

const STEPS = [
  { label: 'Payment confirmed' },
  { label: 'In queue' },
  { label: 'Printing' },
  { label: 'Ready for pickup' },
];

function activeStep(status: string): number {
  switch (status) {
    case 'AWAITING_PAYMENT':
    case 'PAYMENT_PENDING':
      return 0;
    case 'QUEUED':
      return 1;
    case 'PRINTING':
      return 2;
    case 'READY':
    case 'COLLECTED':
      return 3;
    default:
      return 0;
  }
}

function statusMessage(status: string, order: OrderFull): { line1: string; line2?: string } {
  switch (status) {
    case 'AWAITING_PAYMENT':
      return order.payment_provider === 'gateway'
        ? { line1: 'Complete your payment', line2: 'Open the payment page and pay to confirm your order.' }
        : { line1: 'Awaiting payment', line2: 'Confirm payment with the shop counter.' };
    case 'PAYMENT_PENDING':
      return { line1: 'Waiting for payment confirmation', line2: 'The shop will verify your payment shortly.' };
    case 'QUEUED':
      return {
        line1: order.queuePosition > 0 ? `#${order.queuePosition} in queue` : 'Queued for printing',
        line2: order.wait_estimate > 0 ? `Estimated wait: ~${order.wait_estimate} min` : undefined,
      };
    case 'PRINTING':
      return {
        line1: 'Your order is being printed now',
        line2: order.printer_name ? `On printer: ${order.printer_name}` : undefined,
      };
    case 'READY':
      return { line1: 'Your order is ready for pickup', line2: 'Show this pickup token at the counter.' };
    case 'COLLECTED':
      return { line1: 'Order collected', line2: 'Thank you for printing with CampusPrint.' };
    case 'NEEDS_REVIEW':
      return { line1: 'Print issue requires review', line2: 'Please speak with the shop staff at the counter.' };
    case 'CANCELLED':
    case 'EXPIRED':
      return { line1: 'Order cancelled or expired', line2: 'You can start a new order from Home.' };
    default:
      return { line1: 'Checking status…' };
  }
}

const TERMINAL = new Set(['READY', 'COLLECTED', 'CANCELLED', 'EXPIRED', 'NEEDS_REVIEW', 'FAILED']);

export default function StatusScreen() {
  const { orderId } = useParams<{ orderId: string }>();
  const navigate = useNavigate();

  const [order, setOrder] = useState<OrderFull | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isTerminalRef = useRef<boolean>(false);

  const fetchOrder = useCallback(async () => {
    if (!orderId || isTerminalRef.current) return;
    try {
      const res = await api.get<OrderResponse>(`/api/orders/${orderId}`);
      setOrder(res.order);
      setError('');

      if (TERMINAL.has(res.order.status)) {
        isTerminalRef.current = true;
        if (timeoutRef.current) {
          clearTimeout(timeoutRef.current);
          timeoutRef.current = null;
        }
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Could not load order status.');
    } finally {
      setLoading(false);
      // Visibility-aware recursive polling: only schedule next poll if active and tab is visible
      if (!isTerminalRef.current && document.visibilityState === 'visible') {
        timeoutRef.current = setTimeout(fetchOrder, 3000);
      }
    }
  }, [orderId]);

  useEffect(() => {
    isTerminalRef.current = false;
    fetchOrder();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !isTerminalRef.current) {
        // Tab became visible again — poll immediately and restart schedule
        if (timeoutRef.current) clearTimeout(timeoutRef.current);
        fetchOrder();
      } else if (document.visibilityState === 'hidden') {
        // Tab backgrounded — cancel active timeout to save mobile data & battery
        if (timeoutRef.current) {
          clearTimeout(timeoutRef.current);
          timeoutRef.current = null;
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [fetchOrder]);

  if (loading && !order) return <LoadingScreen fullscreen={false} tagline="Checking order status…" />;

  if (error && !order) {
    return (
      <div className="flow-screen-root" style={{ maxWidth: 560, margin: '0 auto' }}>
        <header className="flow-header">
          <button type="button" className="flow-back-btn" onClick={() => navigate('/home')}>
            <ArrowLeft size={20} />
          </button>
          <h1 className="flow-page-title font-heading">Order status</h1>
        </header>

        <Card variant="tint-error" style={{ padding: 18 }}>
          <strong style={{ color: 'var(--error-text)', fontSize: 14 }}>Status check failed</strong>
          <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4 }}>{error}</p>
        </Card>

        <div style={{ marginTop: 16 }}>
          <Button variant="primary" fullWidth onClick={() => navigate('/home')}>
            Back to home
          </Button>
        </div>
      </div>
    );
  }

  if (!order) return null;

  const { status, token } = order;
  const currentStepIdx = activeStep(status);
  const { line1, line2 } = statusMessage(status, order);
  const isTerminalBad =
    status === 'NEEDS_REVIEW' || status === 'CANCELLED' || status === 'EXPIRED' || status === 'FAILED';

  return (
    <div className="flow-screen-root" style={{ maxWidth: 560, margin: '0 auto' }}>
      <header className="flow-header">
        <button
          type="button"
          className="flow-back-btn"
          onClick={() => navigate('/orders')}
          aria-label="Back to orders"
        >
          <ArrowLeft size={20} />
        </button>
        <div style={{ flex: 1 }}>
          <h1 className="flow-page-title font-heading">Order status</h1>
          <div style={{ marginTop: 4 }}>
            <StatusBadge status={status} />
          </div>
        </div>
      </header>

      {/* Pickup Code Token Display */}
      {token && (
        <Card variant="tint-primary" style={{ padding: 24, textAlign: 'center' }}>
          <span style={{ fontSize: 12, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: 0.5, fontWeight: 700 }}>
            Your pickup code
          </span>
          <div
            className="font-heading"
            style={{
              fontSize: 44,
              fontWeight: 800,
              color: 'var(--primary)',
              letterSpacing: 2,
              margin: '8px 0',
            }}
          >
            {token}
          </div>
          <p style={{ fontSize: 13, color: 'var(--muted)' }}>
            Show this code at the counter when collecting your prints.
          </p>
        </Card>
      )}

      {/* Status Summary Banner */}
      <Card style={{ padding: 18 }}>
        <strong style={{ fontSize: 16, color: 'var(--ink)' }}>{line1}</strong>
        {line2 && <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4 }}>{line2}</p>}
      </Card>

      {/* Gateway Payment Link */}
      {status === 'AWAITING_PAYMENT' && order.payment_provider === 'gateway' && order.gateway_url && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Button
            variant="primary"
            fullWidth
            onClick={() => window.open(order.gateway_url!, '_blank', 'noopener,noreferrer')}
            icon={<ExternalLink size={16} />}
          >
            Open payment page
          </Button>
          <p style={{ fontSize: 12, color: 'var(--muted)', textAlign: 'center' }}>
            This page will refresh automatically once payment is verified.
          </p>
        </div>
      )}

      {/* Progress Stepper for Active Order */}
      {!isTerminalBad && (
        <Card style={{ padding: 20 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {STEPS.map((step, idx) => {
              const isDone = idx < currentStepIdx;
              const isActive = idx === currentStepIdx;
              return (
                <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <div
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: '50%',
                      background: isDone
                        ? 'var(--success)'
                        : isActive
                        ? 'var(--primary)'
                        : 'var(--track)',
                      color: isDone || isActive ? '#ffffff' : 'var(--muted)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 12,
                      fontWeight: 700,
                      flexShrink: 0,
                    }}
                  >
                    {isDone ? <CheckCircle2 size={16} /> : idx + 1}
                  </div>
                  <span
                    style={{
                      fontSize: 14,
                      fontWeight: isActive ? 700 : 500,
                      color: isActive ? 'var(--ink)' : isDone ? 'var(--muted)' : '#94a3b8',
                    }}
                  >
                    {step.label}
                  </span>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {/* Live Polling Indicator */}
      {!TERMINAL.has(status) && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, fontSize: 12, color: 'var(--muted)' }}>
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: 'var(--success)',
            }}
          />
          <span>Live · updates automatically</span>
        </div>
      )}

      {/* Quick Navigation Footer */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 12 }}>
        <Button variant="secondary" onClick={() => navigate('/orders')}>
          My orders
        </Button>
        <Button variant="primary" onClick={() => navigate('/home')}>
          New print
        </Button>
      </div>
    </div>
  );
}
