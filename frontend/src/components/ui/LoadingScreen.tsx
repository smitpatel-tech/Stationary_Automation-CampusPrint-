import React from 'react';
import { ProgressBar } from './ProgressBar';

export interface LoadingScreenProps {
  appName?: string;
  tagline?: string;
  footerText?: string;
  fullscreen?: boolean;
}

export const LoadingScreen: React.FC<LoadingScreenProps> = ({
  appName = 'CampusPrint',
  tagline = 'Print your files in minutes',
  footerText = 'Library Hub · Ready to print',
  fullscreen = true,
}) => {
  return (
    <div className={`ui-loading-screen ${fullscreen ? 'fullscreen' : ''}`}>
      <div className="ui-loading-center">
        <div className="ui-loading-logo">CP</div>
        <h1 className="ui-loading-title">{appName}</h1>
        <p className="ui-loading-tagline">{tagline}</p>
        <div className="ui-loading-bar-wrap">
          <ProgressBar value={70} size="sm" className="ui-loading-bar" />
        </div>
      </div>

      {footerText && (
        <div className="ui-loading-footer">
          <span>{footerText}</span>
        </div>
      )}
    </div>
  );
};
