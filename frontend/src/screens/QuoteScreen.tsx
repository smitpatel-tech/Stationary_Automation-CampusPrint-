import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Clock, AlertTriangle } from 'lucide-react';
import { Stepper } from '../components/ui/Stepper';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Banner } from '../components/ui/Banner';
import { LoadingScreen } from '../components/ui/LoadingScreen';
import { DesktopCombinedPrintFlow } from './DesktopCombinedPrintFlow';
import { usePrintOrderFlow } from '../hooks/usePrintOrderFlow';
import { useMediaQuery } from '../hooks/useMediaQuery';

export default function QuoteScreen() {
  const { orderId } = useParams<{ orderId: string }>();
  const navigate = useNavigate();
  const isDesktop = useMediaQuery('(min-width: 1024px)');

  const {
    quote,
    loadingQuote,
    loading,
    error,
    fetchQuote,
  } = usePrintOrderFlow(orderId || '');

  if (!orderId) {
    navigate('/home', { replace: true });
    return null;
  }

  // On desktop screens (≥1024px), render the combined workspace
  if (isDesktop) {
    return <DesktopCombinedPrintFlow orderId={orderId} />;
  }

  if (loading || loadingQuote) {
    return <LoadingScreen fullscreen={false} tagline="Calculating quote…" />;
  }

  if (error || !quote) {
    return (
      <div className="flow-screen-root">
        <header className="flow-header">
          <button
            type="button"
            className="flow-back-btn"
            onClick={() => navigate(`/options/${orderId}`)}
            aria-label="Back"
          >
            <ArrowLeft size={20} />
          </button>
          <h1 className="flow-page-title font-heading">Quote error</h1>
        </header>

        <Banner
          variant="error"
          message={error || 'Could not load quote.'}
        />

        <div style={{ marginTop: 20 }}>
          <Button variant="primary" fullWidth onClick={fetchQuote}>
            Retry calculation
          </Button>
          <div style={{ marginTop: 10 }}>
            <Button variant="ghost" fullWidth onClick={() => navigate('/home')}>
              Back to home
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const { pricing, waitMinutes, availablePrinters } = quote;
  const noPrinters = availablePrinters.length === 0;

  const waitLabel = (mins: number) => {
    if (mins < 2) return 'Under 1 min';
    if (mins < 60) return `~${mins} min`;
    return `~${Math.round(mins / 60)} hr`;
  };

  return (
    <div className="flow-screen-root">
      <header className="flow-header">
        <button
          type="button"
          className="flow-back-btn"
          onClick={() => navigate(`/options/${orderId}`)}
          aria-label="Back to options"
        >
          <ArrowLeft size={20} />
        </button>
        <div style={{ flex: 1 }}>
          <Stepper currentStep={3} totalSteps={4} />
          <h1 className="flow-page-title font-heading" style={{ marginTop: 12 }}>
            Price quote
          </h1>
        </div>
      </header>

      {/* File summary breakdown card (Wireframe 6) */}
      <div className="flow-quote-breakdown-list">
        {pricing.files.map((file, idx) => (
          <Card key={idx} style={{ padding: 18, marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <strong style={{ fontSize: 14, color: 'var(--ink)' }}>
                {file.filename}
              </strong>
              <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--ink)' }}>
                ₹{file.lineTotal.toFixed(2)}
              </span>
            </div>

            <div className="flow-quote-tags" style={{ marginTop: 10 }}>
              <span className="flow-quote-chip">
                {file.color === 'color' ? 'Colour' : 'B&W'}
              </span>
              <span className="flow-quote-chip">
                {file.duplex === 'double' || file.sides === 'double' ? 'Double-sided' : 'Single-sided'}
              </span>
              <span className="flow-quote-chip">
                {file.copies} {file.copies === 1 ? 'copy' : 'copies'}
              </span>
            </div>
          </Card>
        ))}
      </div>

      {/* Total Page Count & Price (Wireframe 6) */}
      <div className="flow-quote-total-card">
        <span className="flow-quote-total-label">
          Total · {pricing.totalPages} {pricing.totalPages === 1 ? 'page' : 'pages'}
        </span>
        <span className="flow-quote-total-amount font-heading">
          ₹{pricing.totalPrice.toFixed(2)}
        </span>
      </div>

      {/* Estimated Wait Card (Wireframe 6) */}
      <Card style={{ padding: 16, marginTop: 16, textAlign: 'center' }}>
        <span style={{ fontSize: 12, color: 'var(--muted)', display: 'block' }}>
          Estimated wait
        </span>
        <strong style={{ fontSize: 14, color: 'var(--ink)', marginTop: 2, display: 'block' }}>
          {waitLabel(waitMinutes)}
        </strong>
      </Card>

      {/* No Printers Available Error Card (Wireframe 6) */}
      {noPrinters && (
        <Card variant="tint-error" style={{ padding: 18, marginTop: 16 }}>
          <strong style={{ fontSize: 14, color: 'var(--error-text)', display: 'block' }}>
            No printers available right now
          </strong>
          <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4, lineHeight: 1.4 }}>
            Try again shortly or check with the shop.
          </p>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 14 }}>
            <Button variant="secondary" size="sm" onClick={fetchQuote}>
              Retry
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate('/home')}
            >
              Call shop
            </Button>
          </div>
        </Card>
      )}

      {/* Bottom Action Button */}
      <div className="flow-sticky-footer">
        <Button
          variant="primary"
          size="lg"
          fullWidth
          disabled={noPrinters}
          onClick={() =>
            navigate(`/payment/${orderId}`, {
              state: { price: pricing.totalPrice },
            })
          }
        >
          Choose payment method
        </Button>
      </div>
    </div>
  );
}
