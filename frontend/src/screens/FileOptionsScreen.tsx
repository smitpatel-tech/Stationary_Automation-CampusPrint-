import { useState, useEffect } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router-dom';
import { ArrowLeft, Minus, Plus } from 'lucide-react';
import { Stepper } from '../components/ui/Stepper';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { FileRow } from '../components/ui/FileRow';
import { Banner } from '../components/ui/Banner';
import { LoadingScreen } from '../components/ui/LoadingScreen';
import { DesktopCombinedPrintFlow } from './DesktopCombinedPrintFlow';
import { usePrintOrderFlow, type FileOptions } from '../hooks/usePrintOrderFlow';
import { useMediaQuery } from '../hooks/useMediaQuery';
import type { UploadedFile } from '../api';

interface LocationState {
  uploadedFiles?: UploadedFile[];
}

export default function FileOptionsScreen() {
  const { orderId } = useParams<{ orderId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const isDesktop = useMediaQuery('(min-width: 1024px)');

  const initialFiles = (location.state as LocationState)?.uploadedFiles;
  const {
    files,
    options,
    quote,
    loading,
    error,
    updateFileOption,
    applyToAllFiles,
    setError,
  } = usePrintOrderFlow(orderId || '', initialFiles);

  const [selectedFileIdx, setSelectedFileIdx] = useState(0);

  if (!orderId) {
    navigate('/home', { replace: true });
    return null;
  }

  // On desktop screens (≥1024px), render the combined Review/Options/Quote workspace
  if (isDesktop) {
    return <DesktopCombinedPrintFlow orderId={orderId} />;
  }

  if (loading) {
    return <LoadingScreen fullscreen={false} />;
  }

  const activeFile = files[selectedFileIdx] || files[0];
  const activeOpts: FileOptions = activeFile
    ? options[activeFile.id] || {
        color: 'bw',
        duplex: 'single',
        orientation: 'portrait',
        copies: 1,
      }
    : { color: 'bw', duplex: 'single', orientation: 'portrait', copies: 1 };

  const estimatedTotal = quote?.pricing?.totalPrice ?? 1.0;

  return (
    <div className="flow-screen-root">
      <header className="flow-header">
        <button
          type="button"
          className="flow-back-btn"
          onClick={() => navigate('/home')}
          aria-label="Back"
        >
          <ArrowLeft size={20} />
        </button>
        <div style={{ flex: 1 }}>
          <Stepper currentStep={2} totalSteps={4} />
          <h1 className="flow-page-title font-heading" style={{ marginTop: 12 }}>
            Print options
          </h1>
        </div>
      </header>

      {error && (
        <Banner
          variant="error"
          message={error}
          onDismiss={() => setError('')}
        />
      )}

      {/* Multiple Files Selector Pills if more than 1 file */}
      {files.length > 1 && (
        <div className="flow-file-tabs" role="tablist">
          {files.map((file, idx) => (
            <button
              key={file.id}
              type="button"
              role="tab"
              aria-selected={idx === selectedFileIdx}
              className={`flow-file-tab ${idx === selectedFileIdx ? 'active' : ''}`}
              onClick={() => setSelectedFileIdx(idx)}
            >
              {file.filename}
            </button>
          ))}
        </div>
      )}

      {/* Active File Preview Row */}
      {activeFile && (
        <FileRow
          name={activeFile.filename}
          pageCount={activeFile.page_count}
          type={activeFile.type}
        />
      )}

      {/* Print Options Form */}
      {activeFile && (
        <div className="flow-options-form">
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
                { value: 'single', label: 'Single' },
                { value: 'double', label: 'Double' },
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
            <div style={{ marginTop: 8 }}>
              <Button
                variant="secondary"
                size="sm"
                fullWidth
                onClick={() => applyToAllFiles(activeOpts)}
              >
                Apply to all files
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Sticky Bottom Action Bar with Live Estimated Total */}
      <div className="flow-sticky-footer">
        <div className="flow-sticky-total-row">
          <span className="flow-sticky-total-label">Estimated total</span>
          <strong className="flow-sticky-total-val font-heading">
            ₹{estimatedTotal.toFixed(2)}
          </strong>
        </div>

        <Button
          variant="primary"
          size="lg"
          fullWidth
          onClick={() => navigate(`/quote/${orderId}`)}
        >
          Get quote
        </Button>
      </div>
    </div>
  );
}
