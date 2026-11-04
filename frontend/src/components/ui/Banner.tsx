import React from 'react';
import { AlertCircle, AlertTriangle, Info, CheckCircle2, X } from 'lucide-react';

export interface BannerProps {
  variant?: 'warning' | 'error' | 'info' | 'success';
  title?: string;
  message?: React.ReactNode;
  onDismiss?: () => void;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
}

export const Banner: React.FC<BannerProps> = ({
  variant = 'warning',
  title,
  message,
  onDismiss,
  action,
  icon,
  className = '',
}) => {
  const defaultIcon = () => {
    switch (variant) {
      case 'warning':
        return <AlertTriangle size={18} aria-hidden="true" />;
      case 'error':
        return <AlertCircle size={18} aria-hidden="true" />;
      case 'success':
        return <CheckCircle2 size={18} aria-hidden="true" />;
      case 'info':
      default:
        return <Info size={18} aria-hidden="true" />;
    }
  };

  return (
    <div className={`ui-banner ui-banner-${variant} ${className}`} role="status">
      <div className="ui-banner-icon">{icon || defaultIcon()}</div>
      <div className="ui-banner-content">
        {title && <strong className="ui-banner-title">{title}</strong>}
        {message && <div className="ui-banner-msg">{message}</div>}
      </div>
      {action && <div className="ui-banner-action">{action}</div>}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="ui-banner-dismiss"
          aria-label="Dismiss message"
        >
          <X size={16} />
        </button>
      )}
    </div>
  );
};
