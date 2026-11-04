import { Link } from 'react-router-dom';

export default function NotFoundScreen() {
  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: '80vh',
      textAlign: 'center',
      padding: '24px',
      fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      color: '#1e293b',
    }}>
      <h1 style={{ fontSize: '72px', margin: '0 0 8px', fontWeight: 800, color: '#334155', letterSpacing: '-0.025em' }}>
        404
      </h1>
      <h2 style={{ fontSize: '22px', margin: '0 0 12px', fontWeight: 600, color: '#1e293b' }}>
        Page Not Found
      </h2>
      <p style={{ color: '#64748b', maxWidth: '360px', margin: '0 0 24px', fontSize: '15px', lineHeight: 1.5 }}>
        The page you are looking for does not exist or has been moved.
      </p>
      <Link
        to="/home"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '10px 20px',
          backgroundColor: '#4f46e5',
          color: '#ffffff',
          borderRadius: '8px',
          textDecoration: 'none',
          fontWeight: 500,
          fontSize: '14px',
          transition: 'background-color 0.15s ease',
        }}
      >
        Go to Home
      </Link>
    </div>
  );
}
