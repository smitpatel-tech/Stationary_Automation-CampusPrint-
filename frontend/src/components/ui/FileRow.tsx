import React from 'react';
import { FileText, Image as ImageIcon, Trash2 } from 'lucide-react';
import { ProgressBar } from './ProgressBar';

export type FileUploadStatus = 'waiting' | 'uploading' | 'processing' | 'done' | 'paused' | 'error';

export interface FileRowProps {
  name: string;
  sizeBytes?: number;
  pageCount?: number;
  type?: string;
  thumbnailUrl?: string;
  onRemove?: () => void;
  uploadStatus?: FileUploadStatus;
  uploadPercent?: number;
  className?: string;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const FileRow: React.FC<FileRowProps> = ({
  name,
  sizeBytes,
  pageCount,
  type,
  thumbnailUrl,
  onRemove,
  uploadStatus,
  uploadPercent = 0,
  className = '',
}) => {
  const isImage = type?.includes('image') || /\.(jpe?g|png|webp)$/i.test(name);
  const ext = name.split('.').pop()?.toUpperCase() || (isImage ? 'IMG' : 'PDF');

  return (
    <div className={`ui-file-row ${className}`}>
      <div className="ui-file-thumb">
        {thumbnailUrl ? (
          <img src={thumbnailUrl} alt={name} className="ui-file-thumb-img" />
        ) : isImage ? (
          <ImageIcon size={20} className="ui-file-icon" />
        ) : (
          <FileText size={20} className="ui-file-icon" />
        )}
      </div>

      <div className="ui-file-info">
        <div className="ui-file-name" title={name}>{name}</div>
        <div className="ui-file-meta">
          <span>{ext}</span>
          {sizeBytes ? <span> · {formatFileSize(sizeBytes)}</span> : null}
          {pageCount ? <span> · {pageCount} {pageCount === 1 ? 'page' : 'pages'}</span> : null}
        </div>

        {/* In-row progress bar if currently uploading or paused */}
        {(uploadStatus === 'uploading' || uploadStatus === 'paused') && (
          <div className="ui-file-progress-wrap">
            <ProgressBar
              value={uploadPercent}
              size="sm"
              tone={uploadStatus === 'paused' ? 'warning' : 'primary'}
            />
          </div>
        )}
      </div>

      <div className="ui-file-actions">
        {onRemove && (
          <button
            type="button"
            className="ui-file-remove-btn"
            onClick={onRemove}
            aria-label={`Remove ${name}`}
          >
            <span className="ui-file-remove-text">Remove</span>
            <Trash2 size={16} className="ui-file-remove-icon" aria-hidden="true" />
          </button>
        )}

        {uploadStatus && (
          <div className="ui-file-status">
            {uploadStatus === 'done' && (
              <span className="ui-status-badge ui-status-ready">Done</span>
            )}
            {uploadStatus === 'processing' && (
              <span className="ui-status-badge ui-status-queued">Processing…</span>
            )}
            {uploadStatus === 'uploading' && (
              <span className="ui-file-pct">{Math.round(uploadPercent)}%</span>
            )}
            {uploadStatus === 'paused' && (
              <span className="ui-status-badge ui-status-draft">
                Paused · {Math.round(uploadPercent)}%
              </span>
            )}
            {uploadStatus === 'waiting' && (
              <span className="ui-status-badge ui-status-done">Waiting</span>
            )}
            {uploadStatus === 'error' && (
              <span className="ui-status-badge ui-status-error">Error</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
