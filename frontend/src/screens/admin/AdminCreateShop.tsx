/**
 * AdminCreateShop.tsx — Form to create a new shop (super-admin only).
 *
 * Calls POST /api/admin/shops { slug, name, ownerEmail? }
 * On success: shows the new shop's slug + a link to its dashboard.
 */

import { useState } from 'react';
import { api } from '../../api';

interface Props {
  onCreated: () => void;
}

export default function AdminCreateShop({ onCreated }: Props) {
  const [slug,       setSlug]       = useState('');
  const [name,       setName]       = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [maxDevices, setMaxDevices] = useState(3);
  const [loading,    setLoading]    = useState(false);
  const [error,      setError]      = useState('');
  const [created,    setCreated]    = useState<{ slug: string; name: string } | null>(null);

  // Slug validation: lowercase letters, digits, hyphens; starts with a letter; 3–40 chars
  const slugOk = /^[a-z][a-z0-9-]{2,39}$/.test(slug);
  const nameOk = name.trim().length >= 2;
  const canSubmit = slugOk && nameOk && maxDevices >= 1 && !loading;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setLoading(true);
    setError('');
    try {
      await api.post('/api/admin/shops', {
        slug:       slug.toLowerCase(),
        name:       name.trim(),
        ownerEmail: ownerEmail.trim() || undefined,
        maxDevices: Math.max(1, Math.floor(maxDevices)),
      });
      setCreated({ slug: slug.toLowerCase(), name: name.trim() });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create shop');
    } finally {
      setLoading(false);
    }
  }

  if (created) {
    return (
      <div style={s.card}>
        <div style={{ fontSize: 28, marginBottom: 8 }}>✅</div>
        <h2 style={s.cardTitle}>Shop created!</h2>
        <p style={{ color: '#64748b', marginBottom: 16 }}>
          <strong>{created.name}</strong> is live at slug <code>{created.slug}</code>.
        </p>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
          <a
            href={`/manager?shop=${created.slug}`}
            target="_blank"
            rel="noreferrer"
            style={s.primaryBtn}
            onClick={() => localStorage.setItem('campusprint_manager_slug', created.slug)}
          >
            Open dashboard ↗
          </a>
          <button style={s.ghostBtn} onClick={onCreated}>
            Back to shop list
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={s.card}>
      <h2 style={s.cardTitle}>Create new shop</h2>
      <p style={{ color: '#64748b', marginBottom: 20, fontSize: 13 }}>
        The slug is the URL-safe identifier used in all API routes and the manager URL.
      </p>

      <form onSubmit={handleSubmit}>
        <div style={s.formRow}>
          <label style={s.label}>Shop slug *</label>
          <input
            style={{ ...s.input, borderColor: slug && !slugOk ? '#ef4444' : '#e2e8f0' }}
            type="text"
            placeholder="e.g. campus-print-hm"
            value={slug}
            onChange={e => setSlug(e.target.value.toLowerCase())}
            autoCapitalize="none"
            spellCheck={false}
            required
          />
          {slug && !slugOk && (
            <div style={s.hint}>
              Lowercase letters, digits, hyphens only. Must start with a letter. 3–40 chars.
            </div>
          )}
        </div>

        <div style={s.formRow}>
          <label style={s.label}>Shop name *</label>
          <input
            style={s.input}
            type="text"
            placeholder="e.g. Campus Print — HM Block"
            value={name}
            onChange={e => setName(e.target.value)}
            required
          />
        </div>

        <div style={s.formRow}>
          <label style={s.label}>Owner email (optional)</label>
          <input
            style={s.input}
            type="email"
            placeholder="owner@college.edu"
            value={ownerEmail}
            onChange={e => setOwnerEmail(e.target.value)}
          />
          <div style={{ ...s.hint, color: '#64748b' }}>
            If provided, this user is added as owner via their existing account (must have logged in at least once).
          </div>
        </div>

        <div style={s.formRow}>
          <label style={s.label}>Max Manager Devices *</label>
          <input
            style={s.input}
            type="number"
            min={1}
            max={20}
            value={maxDevices}
            onChange={e => setMaxDevices(Math.max(1, parseInt(e.target.value || '1', 10)))}
            required
          />
          <div style={{ ...s.hint, color: '#64748b' }}>
            Maximum concurrent manager logins allowed for this shop (default: 3).
          </div>
        </div>

        {error && <div style={s.errorBanner}>{error}</div>}

        <div style={{ display: 'flex', gap: 10 }}>
          <button type="submit" style={{ ...s.primaryBtn, opacity: canSubmit ? 1 : 0.6 }} disabled={!canSubmit}>
            {loading ? 'Creating…' : 'Create shop'}
          </button>
          <button type="button" style={s.ghostBtn} onClick={onCreated}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const s: Record<string, React.CSSProperties> = {
  card: {
    background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8,
    padding: 28, maxWidth: 520,
  },
  cardTitle: {
    margin: '0 0 12px', fontSize: 18, fontWeight: 700, color: '#1e293b',
  },
  formRow: { marginBottom: 16 },
  label: {
    display: 'block', fontWeight: 600, fontSize: 13,
    color: '#1e293b', marginBottom: 4,
  },
  input: {
    width: '100%', boxSizing: 'border-box' as const,
    padding: '8px 10px', border: '1px solid #e2e8f0',
    borderRadius: 6, fontSize: 13, fontFamily: 'inherit',
    background: '#f8fafc', outline: 'none',
  },
  hint: { fontSize: 11, color: '#ef4444', marginTop: 4 },
  errorBanner: {
    background: '#fee2e2', color: '#991b1b', padding: '10px 14px',
    borderRadius: 6, fontSize: 13, marginBottom: 16,
  },
  primaryBtn: {
    display: 'inline-block', padding: '8px 20px', borderRadius: 6,
    background: '#4f46e5', color: '#fff', fontWeight: 600, fontSize: 14,
    border: 'none', cursor: 'pointer', textDecoration: 'none',
  },
  ghostBtn: {
    padding: '8px 20px', borderRadius: 6, border: '1px solid #e2e8f0',
    background: '#fff', color: '#475569', fontWeight: 600, fontSize: 14, cursor: 'pointer',
  },
};
