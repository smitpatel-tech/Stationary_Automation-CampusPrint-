import { useState, useRef, useEffect, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, Plus, UploadCloud, AlertCircle, RefreshCw } from 'lucide-react';
import { api, type UploadedFile, type ApiError } from '../api';
import { useShop } from '../context/ShopContext';
import { useNetworkStatus } from '../hooks/useNetworkStatus';
import { Stepper } from '../components/ui/Stepper';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { ProgressBar } from '../components/ui/ProgressBar';
import { FileRow, formatFileSize, type FileUploadStatus } from '../components/ui/FileRow';
import { Banner } from '../components/ui/Banner';

interface LocationState {
  files?: File[];
}

interface FileUploadItem {
  file: File;
  status: FileUploadStatus;
  percent: number;
}

export default function ShareConfirmScreen() {
  const location = useLocation();
  const navigate = useNavigate();
  const { studentShop } = useShop();
  const { isOnline } = useNetworkStatus();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeXhrRef = useRef<XMLHttpRequest | null>(null);
  const activeOrderIdRef = useRef<string | null>(null);

  const initialFiles = (location.state as LocationState)?.files ?? [];
  const [selectedFiles, setSelectedFiles] = useState<File[]>(initialFiles);

  // Uploading Flow State
  const [isUploading, setIsUploading] = useState(false);
  const [uploadItems, setUploadItems] = useState<FileUploadItem[]>([]);
  const [currentFileIdx, setCurrentFileIdx] = useState<number>(0);
  const [isPaused, setIsPaused] = useState(false);
  const [error, setError] = useState('');

  // Total transferred bytes tracking
  const [totalBytesTransferred, setTotalBytesTransferred] = useState(0);
  const [uploadStartTime, setUploadStartTime] = useState<number | null>(null);

  // If arrived without files, redirect home
  useEffect(() => {
    if (selectedFiles.length === 0 && !isUploading) {
      navigate('/home', { replace: true });
    }
  }, [selectedFiles.length, isUploading, navigate]);

  // Handle adding another file
  const handleAddMoreFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const newFiles = Array.from(e.target.files);
      setSelectedFiles((prev) => [...prev, ...newFiles]);
    }
    e.target.value = '';
  };

  const handleRemoveFile = (index: number) => {
    setSelectedFiles((prev) => prev.filter((_, idx) => idx !== index));
  };

  // Compute total byte size
  const totalSizeBytes = selectedFiles.reduce((acc, f) => acc + f.size, 0);

  // Compute overall progress percentage
  const overallPercent = totalSizeBytes > 0
    ? Math.min(100, Math.round((totalBytesTransferred / totalSizeBytes) * 100))
    : 0;

  // Estimate time remaining
  const calculateTimeRemaining = () => {
    if (!uploadStartTime || totalBytesTransferred <= 0) return 'calculating…';
    const elapsedSeconds = (Date.now() - uploadStartTime) / 1000;
    const bytesPerSecond = totalBytesTransferred / elapsedSeconds;
    if (bytesPerSecond <= 0) return 'calculating…';
    const remainingBytes = Math.max(0, totalSizeBytes - totalBytesTransferred);
    const secondsLeft = Math.round(remainingBytes / bytesPerSecond);
    if (secondsLeft < 3) return 'a few seconds left';
    if (secondsLeft < 60) return `about ${secondsLeft} sec left`;
    return `about ${Math.ceil(secondsLeft / 60)} min left`;
  };

  // Cancel upload explicitly calling xhr.abort()
  const handleCancelUpload = () => {
    if (activeXhrRef.current) {
      activeXhrRef.current.abort();
      activeXhrRef.current = null;
    }
    setIsUploading(false);
    setIsPaused(false);
    navigate('/home');
  };

  // Linear Sequential File Upload Queue
  const updateItemStatus = (idx: number, status: FileUploadStatus, percent = 0) => {
    setUploadItems((prev) =>
      prev.map((it, i) => (i === idx ? { ...it, status, percent } : it))
    );
  };

  const runUploadQueue = useCallback(async (orderId: string, items: FileUploadItem[], startIdx = 0) => {
    for (let i = startIdx; i < items.length; i++) {
      const item = items[i];
      if (item.status === 'done') continue;

      setCurrentFileIdx(i);
      updateItemStatus(i, 'uploading', 0);

      const formData = new FormData();
      formData.append('file', item.file);

      const priorBytes = items
        .slice(0, i)
        .reduce((sum, it) => sum + (it.status === 'done' ? it.file.size : 0), 0);

      try {
        await api.uploadWithProgress<{ files: UploadedFile[] }>(
          `/api/orders/${orderId}/files`,
          formData,
          {
            onXhrCreated: (xhr) => {
              activeXhrRef.current = xhr;
            },
            onProgress: (loaded, total) => {
              const filePercent = total > 0 ? (loaded / total) * 100 : 0;
              setTotalBytesTransferred(priorBytes + loaded);
              updateItemStatus(i, filePercent >= 100 ? 'processing' : 'uploading', filePercent);
            },
          }
        );

        item.status = 'done';
        updateItemStatus(i, 'done', 100);
        setTotalBytesTransferred(priorBytes + item.file.size);
      } catch (err: unknown) {
        activeXhrRef.current = null;
        if ((err as ApiError)?.message === 'Upload cancelled') return;

        setIsPaused(true);
        updateItemStatus(i, 'paused', 0);
        setError('Connection interrupted. Upload paused, will retry automatically.');
        return; // Halt queue until online or user resumes
      }
    }

    // All files finished! Navigate to options screen
    navigate(`/options/${orderId}`, { replace: true });
  }, [navigate]);

  // Start upload
  const handleStartUpload = async () => {
    if (!studentShop) {
      navigate('/shop-select', { state: { files: selectedFiles, returnTo: '/confirm' } });
      return;
    }

    setIsUploading(true);
    setIsPaused(false);
    setError('');
    setUploadStartTime(Date.now());
    setTotalBytesTransferred(0);

    const initialItems: FileUploadItem[] = selectedFiles.map((file) => ({
      file,
      status: 'waiting',
      percent: 0,
    }));
    setUploadItems(initialItems);

    try {
      const res = await api.post<{ order: { id: string } }>('/api/orders', {
        shopSlug: studentShop,
      });
      const orderId = res.order.id;
      activeOrderIdRef.current = orderId;
      runUploadQueue(orderId, initialItems, 0);
    } catch (e: unknown) {
      setIsUploading(false);
      setError(e instanceof Error ? e.message : 'Could not create order. Please try again.');
    }
  };

  // Auto-retry when back online
  useEffect(() => {
    if (isOnline && isPaused && activeOrderIdRef.current) {
      setIsPaused(false);
      setError('');
      const resumeIdx = uploadItems.findIndex((it) => it.status !== 'done');
      if (resumeIdx !== -1) {
        runUploadQueue(activeOrderIdRef.current, uploadItems, resumeIdx);
      }
    }
  }, [isOnline, isPaused, uploadItems, runUploadQueue]);

  // ─────────────────────────────────────────────────────────────────────────────
  // 1. Uploading / Paused Screen (Wireframe 8 & 11)
  // ─────────────────────────────────────────────────────────────────────────────
  if (isUploading) {
    return (
      <div className="flow-screen-root">
        <header className="flow-header">
          <Stepper currentStep={1} totalSteps={4} />
          <div className="flow-title-row">
            <h1 className="flow-page-title font-heading">
              {isPaused ? 'Uploading' : 'Uploading'}
            </h1>
          </div>
        </header>

        {/* Upload Paused Notice (Wireframe 11) */}
        {isPaused ? (
          <Card variant="tint-error" style={{ marginBottom: 20, padding: 18 }}>
            <strong style={{ fontSize: 16, color: 'var(--ink)' }}>
              Upload paused
            </strong>
            <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4, lineHeight: 1.4 }}>
              Connection interrupted at {overallPercent}%. Finished files are saved on the server.
              Upload is paused, will retry automatically when connection returns.
            </p>
            <div style={{ marginTop: 12 }}>
              <ProgressBar value={overallPercent} tone="warning" size="md" />
            </div>
            <div style={{ marginTop: 16, display: 'flex', gap: 10 }}>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  if (activeOrderIdRef.current) {
                    setIsPaused(false);
                    setError('');
                    const resumeIdx = uploadItems.findIndex((it) => it.status !== 'done');
                    if (resumeIdx !== -1) {
                      runUploadQueue(activeOrderIdRef.current, uploadItems, resumeIdx);
                    }
                  }
                }}
              >
                Retry now
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleCancelUpload}
              >
                Cancel upload
              </Button>
            </div>
          </Card>
        ) : (
          /* Active Overall Progress Card (Wireframe 8) */
          <Card variant="tint-primary" style={{ marginBottom: 20, padding: 24 }}>
            <span style={{ fontSize: 13, color: 'var(--primary)', fontWeight: 600 }}>
              Uploading {selectedFiles.length} {selectedFiles.length === 1 ? 'file' : 'files'}
            </span>
            <div className="flow-huge-pct font-heading">
              {overallPercent}%
            </div>
            <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4, marginBottom: 16 }}>
              {formatFileSize(totalBytesTransferred)} of {formatFileSize(totalSizeBytes)} · {calculateTimeRemaining()}
            </p>
            <ProgressBar value={overallPercent} size="md" />
          </Card>
        )}

        {/* Per-file rows list */}
        <div className="flow-files-list">
          {uploadItems.map((item, idx) => (
            <FileRow
              key={`${item.file.name}-${idx}`}
              name={item.file.name}
              sizeBytes={item.file.size}
              type={item.file.type}
              uploadStatus={item.status}
              uploadPercent={item.percent}
            />
          ))}
        </div>

        <div className="flow-upload-footer">
          <p className="flow-keep-open-hint">
            Keep this screen open until upload finishes
          </p>
          <Button
            variant="secondary"
            fullWidth
            onClick={handleCancelUpload}
          >
            Cancel upload
          </Button>
        </div>
      </div>
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 2. Review Files Screen (Wireframe 4)
  // ─────────────────────────────────────────────────────────────────────────────
  return (
    <div className="flow-screen-root">
      {/* Hidden file input for "Add another file" */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,.jpg,.jpeg,.png"
        multiple
        style={{ display: 'none' }}
        onChange={handleAddMoreFiles}
      />

      <header className="flow-header">
        <button
          type="button"
          className="flow-back-btn"
          onClick={() => navigate('/home')}
          aria-label="Back to home"
        >
          <ArrowLeft size={20} />
        </button>
        <div style={{ flex: 1 }}>
          <Stepper currentStep={1} totalSteps={4} />
          <h1 className="flow-page-title font-heading" style={{ marginTop: 12 }}>
            Review files
          </h1>
          <p className="flow-step-caption">
            Step 1 of 4 · Check everything looks right
          </p>
        </div>
      </header>

      {error && (
        <Banner
          variant="error"
          message={error}
          onDismiss={() => setError('')}
        />
      )}

      {/* Selected Files List */}
      <div className="flow-files-list">
        {selectedFiles.map((file, idx) => (
          <FileRow
            key={`${file.name}-${idx}`}
            name={file.name}
            sizeBytes={file.size}
            type={file.type}
            onRemove={() => handleRemoveFile(idx)}
          />
        ))}

        {/* Dashed Add Another File button */}
        <button
          type="button"
          className="flow-add-more-btn"
          onClick={() => fileInputRef.current?.click()}
        >
          <Plus size={18} />
          <span>Add another file</span>
        </button>
      </div>

      {/* Sticky Bottom Actions */}
      <div className="flow-bottom-actions">
        <Button
          variant="primary"
          size="lg"
          fullWidth
          onClick={handleStartUpload}
        >
          Upload {selectedFiles.length} {selectedFiles.length === 1 ? 'file' : 'files'}
        </Button>
        <Button
          variant="ghost"
          fullWidth
          onClick={() => navigate('/home')}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
