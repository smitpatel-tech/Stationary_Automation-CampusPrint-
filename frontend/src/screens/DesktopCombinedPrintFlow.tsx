import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Minus, Plus, AlertTriangle, Clock } from 'lucide-react';
import { Stepper } from '../components/ui/Stepper';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { FileRow } from '../components/ui/FileRow';
import { ErrorState } from '../components/ui/ErrorState';
import { Banner } from '../components/ui/Banner';
import { LoadingScreen } from '../components/ui/LoadingScreen';
import { usePrintOrderFlow, type FileOptions } from '../hooks/usePrintOrderFlow';

export interface DesktopCombinedPrintFlowProps {
  orderId: string;
}

export const DesktopCombinedPrintFlow: React.FC<DesktopCombinedPrintFlowProps> = ({ orderId }) => {
  const navigate = useNavigate();
  const {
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
  } = usePrintOrderFlow(orderId);

  // Active file being configured (default to first file)
  const [activeFileId, setActiveFileId] = React.useState<string>('');

  React.useEffect(() => {
    if (files.length > 0 && !activeFileId) {
      setActiveFileId(files[0].id);
    }
  }, [files, activeFileId]);

  if (loading) {
    return <LoadingScreen fullscreen={false} />;
  }

  const activeFile = files.find((f) => f.id === activeFileId) || files[0];
  const activeOpts: FileOptions = activeFile
    ? options[activeFile.id] || {
        color: 'bw',
        duplex: 'single',
        orientation: 'portrait',
        copies: 1,
      }
    : { color: 'bw', duplex: 'single', orientation: 'portrait', copies: 1 };

  const pricing = quote?.pricing;
  const availablePrinters = quote?.availablePrinters ?? [];
  const noPrinters = availablePrinters.length === 0 && quote !== null;
  const totalPrice = pricing ? pricing.totalPrice : order?.price || 0;
  const totalPages = pricing ? pricing.totalPages : files.reduce((acc, f) => acc + (f.page_count || 1), 0);
  const waitMinutes = quote?.waitMinutes ?? 1;

  const waitLabel = (mins: number) => {
    if (mins < 2) return 'Under 1 min';
    if (mins < 60) return `~${mins} min`;
    return `~${Math.round(mins / 60)} hr`;
  };

  const handleProceedToPayment = () => {
    navigate(`/payment/${orderId}`, {
      state: { price: totalPrice },
    });
  };

  return (
    <div className="flow-desktop-combined">
      {/* Header */}
      <header className="flow-header flow-desktop-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button
            type="button"
            className="flow-back-btn"
            onClick={() => navigate('/home')}
            aria-label="Back to home"
          >
            <ArrowLeft size={20} />
          </button>
          <h1 className="flow-page-title font-heading">New print order</h1>
        </div>

        <Stepper currentStep={2} totalSteps={4} />
      </header>

      {error && (
        <Banner
          variant="error"
          message={error}
          onDismiss={() => setError('')}
        />
      )}

      {/* 2-Column Workspace */}
      <div className="flow-desktop-grid">
        {/* Left Column: Files & Options */}
        <div className="flow-desktop-left-col">
          {/* File selector list */}
          <div className="flow-files-list">
            {files.map((file) => {
              const isSelected = file.id === activeFileId;
              return (
                <div
                  key={file.id}
                  onClick={() => setActiveFileId(file.id)}
                  style={{ cursor: 'pointer' }}
                >
                  <FileRow
                    name={file.filename}
                    pageCount={file.page_count}
                    className={isSelected ? 'ui-file-row-active' : ''}
                  />
                </div>
              );
            })}
          </div>

          {/* Options Card for Active File */}
          {activeFile && (
            <Card style={{ padding: 24, marginTop: 16 }}>
              <div style={{ marginBottom: 20 }}>
                <strong style={{ fontSize: 16, color: 'var(--ink)' }}>Print options</strong>
                <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 2 }}>
                  Configuring {activeFile.filename}
                </p>
              </div>

              {/* COLOUR */}
              <div className="flow-option-group">
                <label className="flow-option-label">COLOUR</label>
                <SegmentedControl
                  value={activeOpts.color}
                  onChange={(val) => updateFileOption(activeFile.id, 'color', val as 'bw' | 'color')}
                  options={[
                    { value: 'bw', label: 'B&W · ₹1' },
                    { value: 'color', label: 'Colour · ₹5' },
                  ]}
                />
              </div>

              {/* SIDES */}
              <div className="flow-option-group">
                <label className="flow-option-label">SIDES</label>
                <SegmentedControl
                  value={activeOpts.duplex}
                  onChange={(val) => updateFileOption(activeFile.id, 'duplex', val as 'single' | 'double')}
                  options={[
                    { value: 'single', label: 'Single-sided' },
                    { value: 'double', label: 'Double-sided' },
                  ]}
                />
              </div>

              {/* ORIENTATION */}
              <div className="flow-option-group">
                <label className="flow-option-label">ORIENTATION</label>
                <SegmentedControl
                  value={activeOpts.orientation}
                  onChange={(val) => updateFileOption(activeFile.id, 'orientation', val as 'portrait' | 'landscape')}
                  options={[
                    { value: 'portrait', label: 'Portrait' },
                    { value: 'landscape', label: 'Landscape' },
                  ]}
                />
              </div>

              {/* COPIES */}
              <div className="flow-option-group">
                <label className="flow-option-label">COPIES</label>
                <div className="flow-copies-stepper">
                  <button
                    type="button"
                    className="flow-stepper-btn"
                    disabled={activeOpts.copies <= 1}
                    onClick={() =>
                      updateFileOption(activeFile.id, 'copies', Math.max(1, activeOpts.copies - 1))
                    }
                    aria-label="Decrease copies"
                  >
                    <Minus size={16} />
                  </button>
                  <span className="flow-stepper-val">{activeOpts.copies}</span>
                  <button
                    type="button"
                    className="flow-stepper-btn"
                    disabled={activeOpts.copies >= 99}
                    onClick={() =>
                      updateFileOption(activeFile.id, 'copies', Math.min(99, activeOpts.copies + 1))
                    }
                    aria-label="Increase copies"
                  >
                    <Plus size={16} />
                  </button>
                </div>
              </div>

              {/* Apply to all files */}
              {files.length > 1 && (
                <div style={{ marginTop: 20 }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => applyToAllFiles(activeOpts)}
                  >
                    Apply to all files
                  </Button>
                </div>
              )}
            </Card>
          )}
        </div>

        {/* Right Column: Sticky Order Summary */}
        <div className="flow-desktop-right-col">
          <Card className="flow-sticky-summary-card">
            <h2 style={{ fontSize: 16, fontWeight: 700, color: 'var(--ink)', marginBottom: 16 }}>
              Order summary
            </h2>

            {/* Line items */}
            <div className="flow-summary-lines">
              <div className="flow-summary-row">
                <span style={{ color: 'var(--muted)', fontSize: 13 }}>
                  {totalPages} {totalPages === 1 ? 'page' : 'pages'} · {activeOpts.color === 'color' ? 'Colour' : 'B&W'} ·{' '}
                  {activeOpts.duplex === 'double' ? 'Double-sided' : 'Single-sided'}
                </span>
                <strong style={{ fontSize: 14 }}>₹{totalPrice.toFixed(2)}</strong>
              </div>

              <div className="flow-summary-row" style={{ marginTop: 8 }}>
                <span style={{ color: 'var(--muted)', fontSize: 13 }}>Estimated wait</span>
                <span style={{ fontSize: 13, fontWeight: 600 }}>{waitLabel(waitMinutes)}</span>
              </div>
            </div>

            <hr className="flow-summary-hr" />

            {/* Total */}
            <div className="flow-summary-total-row">
              <span style={{ fontSize: 15, fontWeight: 600 }}>Total</span>
              <span className="flow-summary-total-price font-heading">
                ₹{totalPrice.toFixed(2)}
              </span>
            </div>

            {/* No printers error card if applicable */}
            {noPrinters && (
              <div style={{ marginTop: 16 }}>
                <Card variant="tint-error" style={{ padding: 14 }}>
                  <strong style={{ fontSize: 13, color: 'var(--error-text)' }}>
                    No printers available right now
                  </strong>
                  <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                    Try again shortly or check with the shop.
                  </p>
                  <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                    <Button variant="secondary" size="sm" onClick={fetchQuote}>
                      Retry
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => navigate('/home')}>
                      Back
                    </Button>
                  </div>
                </Card>
              </div>
            )}

            {/* Sticky Action Button */}
            <div style={{ marginTop: 24 }}>
              <Button
                variant="primary"
                size="lg"
                fullWidth
                disabled={noPrinters || loadingQuote}
                onClick={handleProceedToPayment}
              >
                Choose payment method
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
};
