import React from 'react';

export type OrderStatus =
  | 'DRAFT'
  | 'AWAITING_PAYMENT'
  | 'PAYMENT_PENDING'
  | 'QUEUED'
  | 'PRINTING'
  | 'READY'
  | 'COLLECTED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'FAILED'
  | 'NEEDS_REVIEW'
  | string;

export interface StatusBadgeProps {
  status: OrderStatus;
  label?: string;
  className?: string;
}

export function getStatusConfig(status: OrderStatus): { label: string; tone: 'ready' | 'draft' | 'queued' | 'done' | 'error' } {
  const norm = String(status || '').toUpperCase();
  switch (norm) {
    case 'READY':
      return { label: 'Ready', tone: 'ready' };
    case 'DRAFT':
      return { label: 'Draft', tone: 'draft' };
    case 'QUEUED':
      return { label: 'In queue', tone: 'queued' };
    case 'PRINTING':
      return { label: 'Printing…', tone: 'queued' };
    case 'AWAITING_PAYMENT':
    case 'PAYMENT_PENDING':
      return { label: 'Awaiting payment', tone: 'draft' };
    case 'COLLECTED':
    case 'DONE':
      return { label: 'Done', tone: 'done' };
    case 'CANCELLED':
      return { label: 'Cancelled', tone: 'error' };
    case 'EXPIRED':
      return { label: 'Expired', tone: 'error' };
    case 'NEEDS_REVIEW':
      return { label: 'Needs attention', tone: 'error' };
    case 'FAILED':
      return { label: 'Failed', tone: 'error' };
    default:
      return { label: status, tone: 'done' };
  }
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  status,
  label,
  className = '',
}) => {
  const config = getStatusConfig(status);
  const text = label || config.label;

  return (
    <span className={`ui-status-badge ui-status-${config.tone} ${className}`}>
      <span className="ui-status-dot" aria-hidden="true" />
      <span>{text}</span>
    </span>
  );
};
