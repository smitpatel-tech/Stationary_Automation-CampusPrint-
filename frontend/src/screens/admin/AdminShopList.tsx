/**
 * AdminShopList.tsx — List of all shops with suspend/activate actions.
 */

import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, setMgrSlug } from '../../api';
import type { AdminShop } from './AdminApp';

interface Props {
  shops:     AdminShop[];
  onRefresh: () => void;
}

export default function AdminShopList({ shops, onRefresh }: Props) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null); // shop id being acted on
  const [err,  setErr]  = useState('');

  function openShopDashboard(shop: AdminShop) {
    setMgrSlug(shop.slug);
    navigate(`/manager?shop=${shop.slug}`);
  }

  async function toggleStatus(shop: AdminShop) {
    const action = shop.status === 'active' ? 'suspend' : 'activate';
    if (!confirm(`${action === 'suspend' ? 'Suspend' : 'Re-activate'} shop "${shop.name}"?`)) return;
    setBusy(shop.id);
    setErr('');
    try {
      await api.post(`/api/admin/shops/${shop.id}/${action}`);
      onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Action failed');
    } finally {
      setBusy(null);
    }
  }

  async function updateDeviceLimit(shop: AdminShop) {
    const current = shop.maxDevices ?? 3;
    const input = prompt(`Enter new maximum device limit for "${shop.name}":`, String(current));
    if (!input) return;
    const val = parseInt(input.trim(), 10);
    if (isNaN(val) || val < 1) {
      alert('Please enter a valid number greater than or equal to 1.');
      return;
    }
    setBusy(shop.id);
    setErr('');
    try {
      await api.patch(`/api/admin/shops/${shop.id}`, { maxDevices: val });
      onRefresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to update device limit');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      {/* Toolbar */}
      <div style={s.toolbar}>
        <h2 style={s.heading}>Shops ({shops.length})</h2>
        <div style={{ display: 'flex', gap: 8 }}>
          <button style={s.refreshBtn} onClick={onRefresh}>↻ Refresh</button>
          <Link to="/admin/new" style={s.createBtn}>+ New shop</Link>
        </div>
      </div>

      {err && <div style={s.errorBanner}>{err}</div>}

      {shops.length === 0 ? (
        <div style={s.empty}>No shops yet. <Link to="/admin/new">Create the first one.</Link></div>
      ) : (
        <div style={s.card}>
          <table style={s.table}>
            <thead>
              <tr>
                <th style={s.th}>Name</th>
                <th style={s.th}>Code</th>
                <th style={s.th}>Slug</th>
                <th style={s.th}>Status</th>
                <th style={s.th}>Devices</th>
                <th style={s.th}>Created</th>
                <th style={s.th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {shops.map(shop => (
                <tr key={shop.id} style={s.tr}>
                  <td style={s.td}><strong>{shop.name}</strong></td>
                  <td style={{ ...s.td, fontFamily: 'monospace', fontWeight: 600, color: '#4f46e5' }}>
                    {shop.code ?? '—'}
                  </td>
                  <td style={{ ...s.td, fontFamily: 'monospace', color: '#475569' }}>{shop.slug}</td>
                  <td style={s.td}>
                    <span style={shop.status === 'active' ? s.badgeActive : s.badgeSuspended}>
                      {shop.status}
                    </span>
                  </td>
                  <td style={s.td}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 13, fontFamily: 'monospace', fontWeight: 600, color: '#334155' }}>
                        {shop.activeDevices ?? 0} / {shop.maxDevices ?? 3}
                      </span>
                      <button
                        style={s.editLimitBtn}
                        onClick={() => updateDeviceLimit(shop)}
                        title={`Change device limit (current: ${shop.maxDevices ?? 3})`}
                      >
                        ✏️
                      </button>
                    </div>
                  </td>
                  <td style={{ ...s.td, color: '#64748b', fontSize: 12 }}>
                    {new Date(shop.createdAt).toLocaleDateString()}
                  </td>
                  <td style={s.td}>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        style={s.actionLinkBtn}
                        onClick={() => openShopDashboard(shop)}
                        title={`Open manager dashboard for ${shop.name}`}
                      >
                        Dashboard ↗
                      </button>
                      <button
                        style={shop.status === 'active' ? s.suspendBtn : s.activateBtn}
                        disabled={busy === shop.id}
                        onClick={() => toggleStatus(shop)}
                      >
                        {busy === shop.id
                          ? '…'
                          : shop.status === 'active' ? 'Suspend' : 'Activate'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const s: Record<string, React.CSSProperties> = {
  toolbar: {
    display:        'flex',
    justifyContent: 'space-between',
    alignItems:     'center',
    marginBottom:   16,
  },
  heading: { margin: 0, fontSize: 18, fontWeight: 700, color: '#1e293b' },
  refreshBtn: {
    padding: '7px 14px', borderRadius: 6, border: '1px solid #e2e8f0',
    background: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 600,
    color: '#475569',
  },
  createBtn: {
    padding: '7px 14px', borderRadius: 6, background: '#4f46e5',
    color: '#fff', textDecoration: 'none', fontSize: 13, fontWeight: 600,
  },
  card: {
    background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8,
    overflow: 'auto',
  },
  table: { width: '100%', borderCollapse: 'collapse' },
  th: {
    padding: '10px 14px', textAlign: 'left', fontSize: 11,
    fontWeight: 700, color: '#64748b', textTransform: 'uppercase',
    borderBottom: '1px solid #e2e8f0', whiteSpace: 'nowrap',
  },
  tr: { borderBottom: '1px solid #f1f5f9' },
  td: { padding: '10px 14px', fontSize: 13, verticalAlign: 'middle' },
  badgeActive: {
    background: '#dcfce7', color: '#166534', fontWeight: 600,
    padding: '2px 8px', borderRadius: 10, fontSize: 11,
  },
  badgeSuspended: {
    background: '#fef9c3', color: '#854d0e', fontWeight: 600,
    padding: '2px 8px', borderRadius: 10, fontSize: 11,
  },
  actionLinkBtn: {
    padding: '4px 10px', borderRadius: 4, border: '1px solid #e2e8f0',
    background: '#f8fafc', color: '#4f46e5', textDecoration: 'none',
    fontSize: 12, fontWeight: 600,
  },
  suspendBtn: {
    padding: '4px 10px', borderRadius: 4, border: 'none',
    background: '#fee2e2', color: '#991b1b', cursor: 'pointer',
    fontSize: 12, fontWeight: 600,
  },
  activateBtn: {
    padding: '4px 10px', borderRadius: 4, border: 'none',
    background: '#dcfce7', color: '#166534', cursor: 'pointer',
    fontSize: 12, fontWeight: 600,
  },
  errorBanner: {
    background: '#fee2e2', color: '#991b1b', padding: '10px 14px',
    borderRadius: 6, fontSize: 13, marginBottom: 16,
  },
  editLimitBtn: {
    border: 'none', background: 'transparent', cursor: 'pointer',
    fontSize: 12, padding: '2px 4px', borderRadius: 4,
  },
  empty: { color: '#64748b', padding: 32, textAlign: 'center' },
};
