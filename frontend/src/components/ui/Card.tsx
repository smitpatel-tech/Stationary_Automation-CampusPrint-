import React from 'react';

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: 'surface' | 'tint-primary' | 'tint-warning' | 'tint-error' | 'dashed';
  interactive?: boolean;
}

export const Card: React.FC<CardProps> = ({
  children,
  variant = 'surface',
  interactive = false,
  className = '',
  ...props
}) => {
  return (
    <div
      className={`ui-card ui-card-${variant} ${interactive ? 'ui-card-interactive' : ''} ${className}`}
      {...props}
    >
      {children}
    </div>
  );
};
