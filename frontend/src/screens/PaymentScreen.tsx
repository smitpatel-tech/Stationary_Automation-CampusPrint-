import { useState, useEffect } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { ArrowLeft, Smartphone, CreditCard, Store, Phone, CheckCircle2 } from 'lucide-react';
import { api } from '../api';
import { useShop } from '../context/ShopContext';
import { useAuth } from '../context/AuthContext';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Banner } from '../components/ui/Banner';
import { LoadingScreen } from '../components/ui/LoadingScreen';

interface ShopInfo {
  shopName: string;
  upiId: string;
  enableGateway: boolean;
  enableUpi: boolean;
  enablePayOnDesk: boolean;
  paused: boolean;
}

interface LocationState {
  price?: number;
}

interface PayResponse {
  status: string;
  token: string;
  price: number;
  paymentId: string;
  gatewayUrl?: string;
  gatewayMissing?: boolean;
}

function buildUpiLink(upiId: string, shopName: string, amount: number, ref: string): string {
  return (
    `upi://pay?pa=${encodeURIComponent(upiId)}` +
    `&pn=${encodeURIComponent(shopName)}` +
    `&am=${amount.toFixed(2)}` +
    `&tn=${encodeURIComponent(ref)}` +
    `&cu=INR`
  );
}

function qrSrc(upiLink: string): string {
  return `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(upiLink)}`;
}

export default function PaymentScreen() {
  const { orderId } = useParams<{ orderId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const price = (location.state as LocationState)?.price ?? 0;
  const { studentShop } = useShop();
  const { student } = useAuth();

  const [shop, setShop] = useState<ShopInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState('');

  const [selected, setSelected] = useState<'upi' | 'online' | 'desk'>('upi');

  useEffect(() => {
    const slug = studentShop;
    if (!slug) {
      setLoading(false);
      return;
    }

    api.get<ShopInfo>(`/api/s/${encodeURIComponent(slug)}/info`)
      .then((d) => {
        setShop(d);
        if (d.enableUpi && d.upiId) setSelected('upi');
        else if (d.enableGateway) setSelected('online');
        else if (d.enablePayOnDesk) setSelected('desk');
        setLoading(false);
      })
      .catch(() => {
        setLoading(false);
      });
  }, [studentShop]);

  async function pay(provider: 'mock' | 'direct_upi' | 'gateway' | 'pay_on_desk') {
    setPaying(true);
    setError('');
    try {
      const res = await api.post<PayResponse>(`/api/orders/${orderId}/pay`, { provider });

      if (res.gatewayUrl) {
        window.open(res.gatewayUrl, '_blank', 'noopener,noreferrer');
      }

      navigate(`/status/${orderId}`, {
        state: { token: res.token, gatewayUrl: res.gatewayUrl },
        replace: true,
      });
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Payment failed. Please try again.');
      setPaying(false);
    }
  }

  if (loading) return <LoadingScreen fullscreen={false} tagline="Loading payment options…" />;

  const upiId = shop?.upiId ?? '';
  const shopName = shop?.shopName ?? 'CampusPrint';
  const hasUpi = shop?.enableUpi && upiId.length > 0;
  const hasOnline = shop?.enableGateway;
  const hasDesk = shop?.enablePayOnDesk;

  const upiLink = hasUpi && price > 0 ? buildUpiLink(upiId, shopName, price, orderId ?? '') : null;

  return (
    <div className="flow-screen-root" style={{ maxWidth: 560, margin: '0 auto' }}>
      <header className="flow-header">
        <button
          type="button"
          className="flow-back-btn"
          onClick={() => navigate(-1)}
          aria-label="Back"
        >
          <ArrowLeft size={20} />
        </button>
        <div>
          <h1 className="flow-page-title font-heading">Choose payment method</h1>
          <p className="flow-step-caption">Select how you want to pay</p>
        </div>
      </header>

      {/* Amount Card */}
      <Card variant="tint-primary" style={{ padding: 18 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 13, color: 'var(--muted)' }}>Amount to pay</span>
          <strong className="font-heading" style={{ fontSize: 24, color: 'var(--primary)' }}>
            ₹{price.toFixed(2)}
          </strong>
        </div>
      </Card>

      {error && <Banner variant="error" message={error} onDismiss={() => setError('')} />}

      {!hasUpi && !hasOnline && !hasDesk && (
        <Banner
          variant="error"
          title="No payment methods"
          message="No payment methods are currently enabled by the shop owner."
        />
      )}

      {/* UPI Payment */}
      {hasUpi && (
        <Card
          interactive
          className={selected === 'upi' ? 'ui-card-tint-primary' : ''}
          onClick={() => setSelected('upi')}
          style={{ padding: 20 }}
        >
          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
            <Smartphone size={22} color="var(--primary)" />
            <div style={{ flex: 1 }}>
              <strong style={{ fontSize: 15, color: 'var(--ink)' }}>Pay via UPI</strong>
              <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 2 }}>
                Scan the QR or open in any UPI app, then confirm below.
              </p>
            </div>
          </div>

          {selected === 'upi' && (
            <div style={{ marginTop: 18, borderTop: '1px solid var(--border)', paddingTop: 16 }}>
              {upiLink ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
                  <img
                    src={qrSrc(upiLink)}
                    alt="UPI QR code"
                    width={180}
                    height={180}
                    style={{ borderRadius: 12, border: '1.5px solid var(--border)' }}
                  />
                  <div
                    style={{
                      background: 'var(--segmented-bg)',
                      padding: '4px 12px',
                      borderRadius: 'var(--radius-pill)',
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--ink)',
                    }}
                  >
                    {upiId}
                  </div>
                  <a
                    href={upiLink}
                    className="ui-btn ui-btn-outline ui-btn-sm"
                    style={{ textDecoration: 'none' }}
                  >
                    Open in UPI app
                  </a>
                </div>
              ) : (
                <Banner
                  variant="info"
                  message="UPI ID not configured yet. Ask the shop owner to configure it."
                />
              )}

              {/* Registered phone check */}
              <div
                style={{
                  background: 'var(--page-bg)',
                  border: '1.5px solid var(--border)',
                  borderRadius: 'var(--radius-btn)',
                  padding: 12,
                  marginTop: 16,
                  marginBottom: 16,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, color: 'var(--muted)' }}>Pay from registered phone:</span>
                  <button
                    type="button"
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--primary)',
                      fontWeight: 600,
                      cursor: 'pointer',
                      fontSize: 12,
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      navigate('/profile');
                    }}
                  >
                    Change
                  </button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
                  <Phone size={14} color="var(--primary)" />
                  <strong style={{ fontSize: 14, color: 'var(--ink)' }}>
                    {student?.phone || 'No phone registered'}
                  </strong>
                </div>
              </div>

              <Button
                variant="primary"
                fullWidth
                loading={paying}
                onClick={(e) => {
                  e.stopPropagation();
                  pay('direct_upi');
                }}
              >
                I have paid
              </Button>
            </div>
          )}
        </Card>
      )}

      {/* Online Gateway */}
      {hasOnline && (
        <Card
          interactive
          className={selected === 'online' ? 'ui-card-tint-primary' : ''}
          onClick={() => setSelected('online')}
          style={{ padding: 20 }}
        >
          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
            <CreditCard size={22} color="var(--primary)" />
            <div style={{ flex: 1 }}>
              <strong style={{ fontSize: 15, color: 'var(--ink)' }}>Pay Online</strong>
              <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 2 }}>
                Cards, NetBanking, and UPI via secure payment gateway.
              </p>
            </div>
          </div>

          {selected === 'online' && (
            <div style={{ marginTop: 16, borderTop: '1px solid var(--border)', paddingTop: 16 }}>
              <p style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 14 }}>
                You will be redirected to complete payment securely.
              </p>
              <Button
                variant="primary"
                fullWidth
                loading={paying}
                onClick={(e) => {
                  e.stopPropagation();
                  pay('gateway');
                }}
              >
                Pay ₹{price.toFixed(2)} online
              </Button>
            </div>
          )}
        </Card>
      )}

      {/* Pay at Desk */}
      {hasDesk && (
        <Card
          interactive
          className={selected === 'desk' ? 'ui-card-tint-primary' : ''}
          onClick={() => setSelected('desk')}
          style={{ padding: 20 }}
        >
          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
            <Store size={22} color="var(--primary)" />
            <div style={{ flex: 1 }}>
              <strong style={{ fontSize: 15, color: 'var(--ink)' }}>Pay on Desk</strong>
              <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 2 }}>
                Pay with cash or card directly at the shop counter.
              </p>
            </div>
          </div>

          {selected === 'desk' && (
            <div style={{ marginTop: 16, borderTop: '1px solid var(--border)', paddingTop: 16 }}>
              <p style={{ fontSize: 13, color: 'var(--muted)', marginBottom: 14 }}>
                Your order will be queued. Pay the staff at the desk to start printing.
              </p>
              <Button
                variant="primary"
                fullWidth
                loading={paying}
                onClick={(e) => {
                  e.stopPropagation();
                  pay('pay_on_desk');
                }}
              >
                Pay at desk
              </Button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
