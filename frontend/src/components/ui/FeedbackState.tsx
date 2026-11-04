import React from 'react';
import { AlertTriangle, Clock } from 'lucide-react';
import { Button } from './Button';

export interface FeedbackStateProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  tone?: 'default' | 'warning' | 'error';
  primaryAction?: { label: string; onClick: () => void };
  secondaryAction?: { label: string; onClick: () => void };
  className?: string;
}

export const FeedbackState: React.FC<FeedbackStateProps> = ({
  icon,
  title,
  description,
  tone = 'default',
  primaryAction,
  secondaryAction,
  className = '',
}) => {
  return (
    <div className={`ui-empty-state ui-feedback-${tone} ${className}`}>
      <div className={`ui-empty-icon-wrap ${tone !== 'default' ? 'ui-error-icon-box' : ''}`} aria-hidden="true">
        {icon}
      </div>
      <h3 className="ui-empty-title">{title}</h3>
      <p className="ui-empty-desc">{description}</p>
      {(primaryAction || secondaryAction) && (
        <div className="ui-empty-action">
          {primaryAction && (
            <Button variant="primary" fullWidth onClick={primaryAction.onClick}>
              {primaryAction.label}
            </Button>
          )}
          {secondaryAction && (
            <Button variant="secondary" fullWidth onClick={secondaryAction.onClick}>
              {secondaryAction.label}
            </Button>
          )}
        </div>
      )}
    </div>
  );
};

// Re-export EmptyState for backward-compatibility
export interface EmptyStateProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  className = '',
}) => (
  <FeedbackState
    icon={icon}
    title={title}
    description={description}
    primaryAction={actionLabel && onAction ? { label: actionLabel, onClick: onAction } : undefined}
    className={className}
  />
);

// Re-export ErrorState for backward-compatibility
export interface ErrorStateProps {
  type?: 'timeout' | 'error' | 'no-printers';
  title?: string;
  description?: string;
  onRetry?: () => void;
  onContactShop?: () => void;
  className?: string;
}

export const ErrorState: React.FC<ErrorStateProps> = ({
  type = 'timeout',
  title,
  description,
  onRetry,
  onContactShop,
  className = '',
}) => {
  const icon = type === 'timeout' ? <Clock size={32} /> : <AlertTriangle size={32} />;
  const defaultTitle =
    title ||
    (type === 'timeout'
      ? 'This is taking too long'
      : type === 'no-printers'
      ? 'No printers available right now'
      : 'Something went wrong');

  const defaultDesc =
    description ||
    (type === 'timeout'
      ? 'The server did not respond in time. Your files are safe.'
      : type === 'no-printers'
      ? 'Try again shortly or check with the shop.'
      : 'Please try again or check back later.');

  return (
    <FeedbackState
      icon={icon}
      title={defaultTitle}
      description={defaultDesc}
      tone={type === 'error' ? 'error' : 'warning'}
      primaryAction={onRetry ? { label: 'Retry', onClick: onRetry } : undefined}
      secondaryAction={
        onContactShop
          ? { label: type === 'timeout' ? 'Contact the shop' : 'Call shop', onClick: onContactShop }
          : undefined
      }
      className={className}
    />
  );
};
