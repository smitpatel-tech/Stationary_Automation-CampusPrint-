import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, User, Phone, Mail, CheckCircle2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api, type Student } from '../api';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Banner } from '../components/ui/Banner';

export default function ProfileScreen() {
  const { student, updateStudent, logout, isSuperAdmin, memberships } = useAuth();
  const navigate = useNavigate();

  const isProfileComplete = Boolean(student?.profileComplete ?? student?.profile_complete);

  const [name, setName] = useState(student?.name ?? '');
  const [phone, setPhone] = useState(student?.phone ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (student?.name) setName(student.name);
    if (student?.phone) setPhone(student.phone);
  }, [student]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimPhone = phone.trim().replace(/\s+/g, '');
    if (!trimPhone || trimPhone.length < 10) {
      setError('Please enter a valid 10-digit mobile number.');
      return;
    }

    setLoading(true);
    setError('');
    setSaved(false);

    try {
      const res = await api.post<{ user: Student }>('/api/students/profile', {
        name: name.trim() || student?.name,
        phone: trimPhone,
      });
      updateStudent(res.user);

      if (!isProfileComplete) {
        if (isSuperAdmin) {
          navigate('/admin', { replace: true });
        } else if (memberships.length > 0) {
          navigate('/manager', { replace: true });
        } else {
          navigate('/home', { replace: true });
        }
      } else {
        setSaved(true);
        setTimeout(() => setSaved(false), 3000);
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Could not save profile. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flow-screen-root" style={{ maxWidth: 560, margin: '0 auto' }}>
      <header className="flow-header">
        <button
          type="button"
          className="flow-back-btn"
          onClick={() => {
            if (!isProfileComplete) {
              logout();
            } else {
              navigate('/home');
            }
          }}
          aria-label={isProfileComplete ? 'Back to home' : 'Sign out'}
        >
          <ArrowLeft size={20} />
        </button>
        <div>
          <h1 className="flow-page-title font-heading">
            {isProfileComplete ? 'Your profile' : 'Complete your profile'}
          </h1>
          <p className="flow-step-caption">
            {isProfileComplete
              ? 'Used by campus print shops to verify your orders'
              : 'Enter your phone number to collect prints at the counter'}
          </p>
        </div>
      </header>

      {error && <Banner variant="error" message={error} onDismiss={() => setError('')} />}

      {saved && (
        <Banner
          variant="success"
          icon={<CheckCircle2 size={18} />}
          message="Profile saved successfully."
        />
      )}

      <Card style={{ padding: 24 }}>
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {/* Email (Read-only) */}
          {student?.email && (
            <div className="signin-field-group">
              <label className="signin-field-label">Google Account</label>
              <div style={{ position: 'relative' }}>
                <input
                  type="text"
                  value={student.email}
                  readOnly
                  disabled
                  className="signin-input"
                  style={{ background: 'var(--page-bg)', color: 'var(--muted)' }}
                />
              </div>
            </div>
          )}

          {/* Full Name */}
          <div className="signin-field-group">
            <label htmlFor="prof-name" className="signin-field-label">
              Your name
            </label>
            <input
              id="prof-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Full name"
              autoComplete="name"
              required
              className="signin-input"
            />
          </div>

          {/* Mobile number */}
          <div className="signin-field-group">
            <label htmlFor="prof-phone" className="signin-field-label">
              Mobile number
            </label>
            <input
              id="prof-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="10-digit mobile number"
              autoComplete="tel"
              inputMode="numeric"
              required
              className="signin-input"
            />
            <span style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
              Shop staff checks this phone number when verifying UPI / desk payments.
            </span>
          </div>

          <div style={{ marginTop: 8 }}>
            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              loading={loading}
              disabled={!name.trim() || !phone.trim()}
            >
              {isProfileComplete ? 'Save changes' : 'Continue'}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
