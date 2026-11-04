import React from 'react';

export interface StepItem {
  id: number;
  label: string;
}

export interface StepperProps {
  currentStep: number; // 1-indexed (e.g., 1, 2, 3, 4)
  totalSteps?: number;
  steps?: StepItem[];
  className?: string;
}

const DEFAULT_STEPS: StepItem[] = [
  { id: 1, label: 'Files' },
  { id: 2, label: 'Options' },
  { id: 3, label: 'Quote' },
  { id: 4, label: 'Pay' },
];

export const Stepper: React.FC<StepperProps> = ({
  currentStep,
  totalSteps = 4,
  steps = DEFAULT_STEPS,
  className = '',
}) => {
  return (
    <div className={`ui-stepper-container ${className}`}>
      {/* Mobile 4-segment progress bar */}
      <div className="ui-stepper-mobile" aria-label={`Step ${currentStep} of ${totalSteps}`}>
        {Array.from({ length: totalSteps }).map((_, idx) => {
          const stepNum = idx + 1;
          const isDone = stepNum < currentStep;
          const isActive = stepNum === currentStep;
          return (
            <div
              key={stepNum}
              className={`ui-stepper-bar-segment ${isActive ? 'active' : isDone ? 'done' : ''}`}
            />
          );
        })}
      </div>

      {/* Desktop numbered circular step indicator */}
      <div className="ui-stepper-desktop">
        {steps.map((step) => {
          const isActive = step.id === currentStep;
          const isDone = step.id < currentStep;
          return (
            <div
              key={step.id}
              className={`ui-stepper-desktop-step ${isActive ? 'active' : isDone ? 'done' : ''}`}
            >
              <span className="ui-step-circle">{step.id}</span>
              <span className="ui-step-label">{step.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
