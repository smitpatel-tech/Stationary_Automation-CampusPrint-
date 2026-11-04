import React from 'react';

export interface SkeletonProps extends React.HTMLAttributes<HTMLDivElement> {
  width?: string | number;
  height?: string | number;
  rounded?: 'sm' | 'md' | 'lg' | 'pill' | 'circle';
}

export const Skeleton: React.FC<SkeletonProps> = ({
  width,
  height,
  rounded = 'md',
  className = '',
  style,
  ...props
}) => {
  return (
    <div
      className={`ui-skeleton ui-skeleton-${rounded} ${className}`}
      style={{
        width: typeof width === 'number' ? `${width}px` : width,
        height: typeof height === 'number' ? `${height}px` : height,
        ...style,
      }}
      aria-hidden="true"
      {...props}
    />
  );
};

export const OrderCardSkeleton: React.FC = () => {
  return (
    <div className="ui-card ui-skeleton-order-card">
      <div className="ui-skeleton-row-between">
        <Skeleton width={80} height={22} rounded="pill" />
        <Skeleton width={60} height={18} />
      </div>
      <div style={{ marginTop: 12 }}>
        <Skeleton width="60%" height={20} />
      </div>
      <div style={{ marginTop: 8 }}>
        <Skeleton width="40%" height={14} />
      </div>
    </div>
  );
};

export const FileRowSkeleton: React.FC = () => {
  return (
    <div className="ui-file-row ui-skeleton-file-row">
      <Skeleton width={44} height={44} rounded="md" />
      <div style={{ flex: 1, minWidth: 0, paddingLeft: 12 }}>
        <Skeleton width="70%" height={16} />
        <div style={{ marginTop: 6 }}>
          <Skeleton width="30%" height={12} />
        </div>
      </div>
      <Skeleton width={60} height={20} rounded="pill" />
    </div>
  );
};
