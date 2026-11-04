import React from 'react';

export interface SegmentOption<T extends string | number> {
  value: T;
  label: React.ReactNode;
  hint?: string;
}

export interface SegmentedControlProps<T extends string | number> {
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  name?: string;
  className?: string;
  fullWidth?: boolean;
}

export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  name,
  className = '',
  fullWidth = true,
}: SegmentedControlProps<T>) {
  return (
    <div
      className={`ui-segmented ${fullWidth ? 'ui-segmented-full' : ''} ${className}`}
      role="radiogroup"
      aria-label={name}
    >
      {options.map((opt) => {
        const isSelected = opt.value === value;
        return (
          <button
            key={String(opt.value)}
            type="button"
            role="radio"
            aria-checked={isSelected}
            className={`ui-segmented-item ${isSelected ? 'active' : ''}`}
            onClick={() => onChange(opt.value)}
          >
            <span className="ui-segmented-label">{opt.label}</span>
            {opt.hint && <span className="ui-segmented-hint">{opt.hint}</span>}
          </button>
        );
      })}
    </div>
  );
}
