import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api, setMgrSlug, type Student, type ShopMembership, type DefaultShopInfo } from '../api';
import { Button } from '../components/ui/Button';
import { Banner } from '../components/ui/Banner';
import { StatusBadge } from '../components/ui/StatusBadge';

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID as string;

interface GoogleAuthResponse {
  token:           string;
  user:            Student;
  defaultShop?:    DefaultShopInfo | null;
  profileComplete: boolean;
  isSuperAdmin?:   boolean;
  memberships?:    ShopMembership[];
}

export default function LoginScreen() {
  const { token, login, isSuperAdmin, memberships } = useAuth();
  const navigate             = useNavigate();
  const [searchParams]       = useSearchParams();
  const btnRef               = useRef<HTMLDivElement>(null);
  const [error,    setError] = useState('');
  const [loading,  setLoading] = useState(false);
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [campusId, setCampusId] = useState('');

  // If already logged in, honour ?next or role-based default
  useEffect(() => {
    if (token) {
      const next = searchParams.get('next');
      if (next) {
        navigate(next, { replace: true });
      } else if (isSuperAdmin) {
        navigate('/admin', { replace: true });
      } else if (memberships.length > 0) {
        navigate('/manager', { replace: true });
      } else {
        navigate('/home', { replace: true });
      }
    }
  }, [token, isSuperAdmin, memberships, navigate, searchParams]);

  // Initialise GSI once the script has loaded
  useEffect(() => {
    if (!CLIENT_ID) return;

    const tryInit = () => {
      if (!window.google?.accounts?.id) return false;

      window.google.accounts.id.initialize({
        client_id:             CLIENT_ID,
        callback:              handleGoogleCredential,
        cancel_on_tap_outside: false,
      });

      if (btnRef.current) {
        window.google.accounts.id.renderButton(btnRef.current, {
          theme:         'outline',
          size:          'large',
          text:          'continue_with',
          width:         280,
          logo_alignment:'center',
        });
      }

      return true;
    };

    if (!tryInit()) {
      const id = setInterval(() => {
        if (tryInit()) clearInterval(id);
      }, 100);
      return () => clearInterval(id);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleGoogleCredential({ credential }: { credential: string }) {
    setLoading(true);
    setError('');
    try {
      const data = await api.post<GoogleAuthResponse>('/api/auth/google', { idToken: credential });
      login(data.token, data.user, Boolean(data.isSuperAdmin), data.memberships ?? [], data.defaultShop ?? null);

      const next = searchParams.get('next');
      if (next) {
        navigate(next, { replace: true });
        return;
      }

      if (data.isSuperAdmin) {
        navigate('/admin', { replace: true });
      } else if (data.memberships && data.memberships.length > 0) {
        if (data.memberships.length === 1) {
          setMgrSlug(data.memberships[0].shopSlug);
        }
        navigate('/manager', { replace: true });
      } else if (data.profileComplete) {
        navigate('/home', { replace: true });
      } else {
        navigate('/profile', { replace: true });
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Sign-in failed. Please try again.');
      setLoading(false);
    }
  }

  function handleEmailSignIn(e: React.FormEvent) {
    e.preventDefault();
    if (!campusId.trim()) {
      setError('Please enter your campus email or student ID.');
      return;
    }
    setError('Campus single sign-on is linked to Google Auth. Please tap "Continue with Google" above.');
  }

  return (
    <div className="signin-page-root">
      <div className="signin-container">
        {/* Left Side (Desktop Blue Panel) / Mobile Hero */}
        <div className="signin-left-panel">
          <div className="signin-brand-badge" aria-hidden="true">CP</div>
          <h1 className="signin-hero-title font-heading">CampusPrint</h1>
          <p className="signin-hero-tagline">Print your files in minutes</p>

          <div className="signin-steps-list">
            <div className="signin-step-row">
              <span className="signin-step-circle signin-step-1">1</span>
              <div className="signin-step-text">
                <strong>Upload</strong>
                <span>A PDF or image</span>
              </div>
            </div>

            <div className="signin-step-row">
              <span className="signin-step-circle signin-step-2">2</span>
              <div className="signin-step-text">
                <strong>Choose options</strong>
                <span>Colour, sides and copies</span>
              </div>
            </div>

            <div className="signin-step-row">
              <span className="signin-step-circle signin-step-3">3</span>
              <div className="signin-step-text">
                <strong>Collect</strong>
                <span>Pick up at the campus station</span>
              </div>
            </div>
          </div>
        </div>

        {/* Right Side (Form & Auth actions) */}
        <div className="signin-right-panel">
          <div className="signin-panel-content">
            <div className="signin-form-header">
              <h2 className="signin-welcome-title font-heading">Welcome back</h2>
              <p className="signin-welcome-sub">Sign in to start printing</p>
            </div>

            {error && (
              <Banner
                variant="error"
                message={error}
                onDismiss={() => setError('')}
              />
            )}

            {!CLIENT_ID && (
              <Banner
                variant="warning"
                title="Google Client ID missing"
                message="Set VITE_GOOGLE_CLIENT_ID in your .env configuration."
              />
            )}

            <div className="signin-google-box">
              <div ref={btnRef} className="signin-gsi-button-wrap" />
            </div>

            <div className="signin-divider">
              <span className="signin-divider-line" />
              <span className="signin-divider-label">or</span>
              <span className="signin-divider-line" />
            </div>

            {/* Campus Email / ID Input */}
            <form onSubmit={handleEmailSignIn} className="signin-email-form">
              <div className="signin-field-group">
                <label htmlFor="campusId" className="signin-field-label">
                  Campus email or student ID
                </label>
                <input
                  id="campusId"
                  type="text"
                  placeholder="e.g. s123456@campus.edu"
                  value={campusId}
                  onChange={(e) => setCampusId(e.target.value)}
                  className="signin-input"
                  disabled={loading}
                />
              </div>

              <Button
                type="submit"
                variant="primary"
                fullWidth
                loading={loading}
              >
                Sign in with campus email
              </Button>
            </form>

            <div className="signin-status-pill-wrap">
              <span className="ui-status-badge ui-status-ready">
                <span className="ui-status-dot" aria-hidden="true" />
                <span>Library Hub · Ready to print</span>
              </span>
            </div>

            <p className="signin-legal-text">
              By continuing you agree to the terms of use
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
