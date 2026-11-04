import React, { useState } from 'react';
import { WifiOff, SignalHigh } from 'lucide-react';
import { Button } from './Button';

export interface NoInternetScreenProps {
  onRetry?: () => Promise<boolean> | void;
  onViewDrafts?: () => void;
}

export const NoInternetScreen: React.FC<NoInternetScreenProps> = ({
  onRetry,
  onViewDrafts,
}) => {
  const [retrying, setRetrying] = useState(false);

  const handleRetry = async () => {
    if (!onRetry) return;
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div className="ui-no-internet-screen" role="alert" aria-live="assertive">
      <div className="ui-no-internet-card">
        <div className="ui-no-internet-icon-box" aria-hidden="true">
          <WifiOff size={36} className="ui-no-internet-icon" />
        </div>

        <h1 className="ui-no-internet-title">No internet connection</h1>
        <p className="ui-no-internet-msg">
          Check your Wi-Fi or mobile data, then try again.
        </p>

        <p className="ui-no-internet-sub">
          We will reconnect automatically when you are back online
        </p>

        <div className="ui-no-internet-actions">
          <Button
            variant="primary"
            fullWidth
            loading={retrying}
            onClick={handleRetry}
          >
            Try again
          </Button>

          {onViewDrafts && (
            <Button
              variant="secondary"
              fullWidth
              onClick={onViewDrafts}
            >
              View saved drafts
            </Button>
          )}
        </div>
      </div>
    </div>
  );
};
