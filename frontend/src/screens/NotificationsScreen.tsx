import React, { useState, useEffect } from 'react';
import { Bell, CheckCircle2, AlertCircle } from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { subscribeToPush } from '../utils/push';

export default function NotificationsScreen() {
  const [permission, setPermission] = useState<NotificationPermission>('default');
  const [enabling, setEnabling] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if ('Notification' in window) {
      setPermission(Notification.permission);
    }
  }, []);

  async function handleEnable() {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) {
      setMessage('Notifications are not supported in this browser.');
      return;
    }

    setEnabling(true);
    setMessage('');
    try {
      const res = await Notification.requestPermission();
      setPermission(res);
      if (res === 'granted') {
        const ok = await subscribeToPush();
        setMessage(ok ? 'Notifications enabled successfully.' : 'Could not subscribe to push alerts.');
      }
    } catch {
      setMessage('Could not enable notifications. Please check your browser settings.');
    } finally {
      setEnabling(false);
    }
  }

  return (
    <div className="student-page">
      <header className="student-page-header">
        <h1 className="student-page-title font-heading">Notifications</h1>
        <p className="student-page-subtitle">Stay updated on your print orders</p>
      </header>

      <div className="student-page-content" style={{ maxWidth: 640 }}>
        <Card variant="tint-primary" style={{ padding: 20, marginBottom: 20 }}>
          <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: '50%',
                background: 'var(--primary)',
                color: '#fff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
              aria-hidden="true"
            >
              <Bell size={20} />
            </div>

            <div style={{ flex: 1, minWidth: 0 }}>
              <strong style={{ fontSize: 16, display: 'block', color: 'var(--ink)' }}>
                Order status alerts
              </strong>
              <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4, lineHeight: 1.4 }}>
                Get an instant notification the moment your print order is at the counter, so you never have to wait in line.
              </p>

              <div style={{ marginTop: 14 }}>
                {permission === 'granted' ? (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 13,
                      fontWeight: 600,
                      color: 'var(--success)',
                    }}
                  >
                    <CheckCircle2 size={16} />
                    Notifications active
                  </span>
                ) : (
                  <Button
                    variant="primary"
                    size="sm"
                    loading={enabling}
                    onClick={handleEnable}
                  >
                    Enable notifications
                  </Button>
                )}
              </div>
            </div>
          </div>

          {message && (
            <p style={{ fontSize: 12, color: 'var(--muted)', marginTop: 12 }}>{message}</p>
          )}
        </Card>

        <Card style={{ padding: 32, textAlign: 'center' }}>
          <div style={{ color: 'var(--muted)', marginBottom: 8 }} aria-hidden="true">
            <Bell size={32} style={{ opacity: 0.4 }} />
          </div>
          <h3 style={{ fontSize: 16, fontWeight: 600, color: 'var(--ink)' }}>No recent alerts</h3>
          <p style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4 }}>
            When your order status changes, you will see notifications here.
          </p>
        </Card>
      </div>
    </div>
  );
}
