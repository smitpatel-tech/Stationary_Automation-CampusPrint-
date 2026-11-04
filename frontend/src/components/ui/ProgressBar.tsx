import React from 'react';

export interface ProgressBarProps {
  value: number; // 0 to 100
  tone?: 'primary' | 'warning' | 'error' | 'success';
  size?: 'sm' | 'md' | 'lg';
  label?: string;
  className?: string;
}

export const ProgressBar: React.FC<ProgressBarProps> = ({
  value,
  tone = 'primary',
  size = 'md',
  label = 'Progress',
  className = '',
}) => {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));

  return (
    <div
      className={`ui-progress-track ui-progress-${size} ${className}`}
      role="progressbar"
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
    >
      <div
        className={`ui-progress-fill ui-progress-fill-${tone}`}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
};
