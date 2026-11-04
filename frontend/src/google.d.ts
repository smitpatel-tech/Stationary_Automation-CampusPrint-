/**
 * Ambient type declarations for Google Identity Services (GIS).
 * The GSI library is loaded via <script> in index.html and attaches to window.google.
 */
interface Window {
  google: {
    accounts: {
      id: {
        initialize(config: {
          client_id: string;
          callback: (response: { credential: string }) => void;
          auto_select?: boolean;
          cancel_on_tap_outside?: boolean;
        }): void;
        renderButton(
          element: HTMLElement | null,
          options: {
            theme?: 'outline' | 'filled_blue' | 'filled_black';
            size?: 'large' | 'medium' | 'small';
            text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
            width?: number;
            logo_alignment?: 'left' | 'center';
          }
        ): void;
        prompt(): void;
        disableAutoSelect(): void;
      };
    };
  };
}
