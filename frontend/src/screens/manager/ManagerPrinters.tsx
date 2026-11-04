import { useState, useEffect, useCallback } from 'react';
import { api } from '../../api';

// ─── Types ────────────────────────────────────────────────────────────────────
interface Printer {
  id:                 string;
  name:               string;          // OS name from agent
  displayName?:       string;          // resolved display name
  display_name?:      string;
  displayNameCustom?: string | null;   // manager's nickname
  display_name_custom?: string | null;
  liveStatus?:        string;
  live_status?:       string;
  supportsColor?:     boolean;
  supports_color?:    boolean;
  supportsDuplex?:    boolean;
  supports_duplex?:   boolean;
  acceptsBw?:         boolean;
  accepts_bw?:        boolean;
  acceptsColor?:      boolean;
  accepts_color?:     boolean;
  acceptsSingle?:     boolean;
  accepts_single?:    boolean;
  acceptsDouble?:     boolean;
  accepts_double?:    boolean;
  acceptingJobs?:     boolean;
  accepting_jobs?:    boolean;
  queueCount?:        number;
  queue_count?:       number;
  minutesSince?:      number | null;
  minutes_since?:     number | null;
  enabled?:           boolean;
}

function g<T>(o: Record<string, any>, camel: string, snake: string, fallback: T): T {
  const v = o[camel] ?? o[snake];
  return v !== undefined ? v : fallback;
}

// ─── Edit state ───────────────────────────────────────────────────────────────
interface EditState {
  displayNameCustom: string;
  acceptsBw:         boolean;
  acceptsColor:      boolean;
  acceptsSingle:     boolean;
  acceptsDouble:     boolean;
  acceptingJobs:     boolean;
}

// ─── Status helpers ───────────────────────────────────────────────────────────
function resolveStatus(p: Record<string, any>): 'online' | 'idle' | 'offline' {
  const ls = (p.liveStatus ?? p.live_status ?? '').toLowerCase();
  if (ls === 'printing') return 'online';
  if (ls === 'idle')     return 'idle';
  return 'offline';
}

function isOnlineRecently(p: Record<string, any>): boolean {
  const mins = p.minutesSince ?? p.minutes_since;
  return mins !== null && mins !== undefined && mins < 5;
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function ManagerPrinters({ slug }: { slug: string }) {
  const [printers,  setPrinters]  = useState<Printer[]>([]);
  const [loading,   setLoading]   = useState(true);
  const [editId,    setEditId]    = useState<string | null>(null);
  const [editState, setEditState] = useState<EditState | null>(null);
  const [saving,    setSaving]    = useState(false);

  const fetchPrinters = useCallback(async () => {
    if (!slug) return;
    try {
      const res = await api.get<{ printers: Printer[] }>(`/api/shops/${slug}/printers`);
      setPrinters(res.printers ?? []);
    } catch (err) { console.error(err); }
    finally { setLoading(false); }
  }, [slug]);

  useEffect(() => {
    fetchPrinters();
    const id = setInterval(fetchPrinters, 15_000);
    return () => clearInterval(id);
  }, [fetchPrinters]);

  // ── Agent bar status ──────────────────────────────────────────────────────
  const connected = printers.some(p => isOnlineRecently(p as Record<string, any>));
  const lastSeen  = printers.reduce((best, p) => {
    const mins = (p as any).minutesSince ?? (p as any).minutes_since;
    if (mins == null) return best;
    return best === null || mins < best ? mins : best;
  }, null as number | null);

  // ── Edit helpers ──────────────────────────────────────────────────────────
  function openEdit(p: Printer) {
    const o = p as Record<string, any>;
    setEditId(p.id);
    setEditState({
      displayNameCustom: g(o, 'displayNameCustom', 'display_name_custom', '') ?? '',
      acceptsBw:         g(o, 'acceptsBw',         'accepts_bw',         true),
      acceptsColor:      g(o, 'acceptsColor',       'accepts_color',      false),
      acceptsSingle:     g(o, 'acceptsSingle',      'accepts_single',     true),
      acceptsDouble:     g(o, 'acceptsDouble',      'accepts_double',     false),
      acceptingJobs:     g(o, 'acceptingJobs',      'accepting_jobs',     true),
    });
  }

  async function saveEdit(p: Printer) {
    if (!editState) return;
    setSaving(true);
    try {
      await api.put(`/api/shops/${slug}/printers/${p.id}`, {
        displayNameCustom: editState.displayNameCustom || null,
        acceptsBw:         editState.acceptsBw,
        acceptsColor:      editState.acceptsColor,
        acceptsSingle:     editState.acceptsSingle,
        acceptsDouble:     editState.acceptsDouble,
        acceptingJobs:     editState.acceptingJobs,
      });
      setEditId(null);
      setEditState(null);
      await fetchPrinters();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function toggleAccepting(p: Printer, val: boolean) {
    const o = p as Record<string, any>;
    try {
      await api.put(`/api/shops/${slug}/printers/${p.id}`, {
        acceptingJobs:     val,
        displayNameCustom: g(o, 'displayNameCustom', 'display_name_custom', null),
        acceptsBw:         g(o, 'acceptsBw',         'accepts_bw',         true),
        acceptsColor:      g(o, 'acceptsColor',       'accepts_color',      false),
        acceptsSingle:     g(o, 'acceptsSingle',      'accepts_single',     true),
        acceptsDouble:     g(o, 'acceptsDouble',      'accepts_double',     false),
      });
      await fetchPrinters();
    } catch (e) {
      alert((e as Error).message);
    }
  }

  if (loading) return <div style={{ padding: 32, color: '#94a3b8' }}>Loading printers…</div>;

  // ─── Empty state ──────────────────────────────────────────────────────────
  if (printers.length === 0) {
    return (
      <div>
        <h2 className="mgr-page-title">Printers</h2>

        {/* Agent bar */}
        <div className="mgr-agent-bar" style={{ marginBottom: 20 }}>
          Desktop agent: Not connected
        </div>

        {/* Orange banner */}
        <div style={{
          border: '2px dashed #f59e0b', borderRadius: 12, padding: '20px 24px',
          background: '#fffbeb', marginBottom: 20, color: '#92400e', fontWeight: 600,
        }}>
          No printer connected. Students can't print until a printer is set up.
        </div>

        {/* Setup card */}
        <div className="mgr-card">
          <div className="mgr-card-title">Set up in 3 steps</div>
          <div className="mgr-setup-steps" style={{ marginTop: 12 }}>
            <div className="mgr-setup-step">
              <div className="mgr-step-num">1</div>
              <div>
                <div style={{ fontWeight: 600 }}>Install the desktop agent</div>
                <button className="mgr-btn mgr-btn-primary mgr-btn-sm" style={{ marginTop: 8 }}
                  onClick={() => alert('Agent download not yet configured — contact your admin.')}>
                  Download Agent
                </button>
              </div>
            </div>
            <div className="mgr-setup-step">
              <div className="mgr-step-num">2</div>
              <div>
                <div style={{ fontWeight: 600 }}>Sign in on the agent</div>
                <div style={{ fontSize: 13, color: '#64748b' }}>Use the pairing code from Settings</div>
              </div>
            </div>
            <div className="mgr-setup-step">
              <div className="mgr-step-num">3</div>
              <div>
                <div style={{ fontWeight: 600 }}>Printers appear automatically</div>
                <div style={{ fontSize: 13, color: '#64748b' }}>The agent detects all OS printers</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ─── Main view ────────────────────────────────────────────────────────────
  return (
    <div>
      <h2 className="mgr-page-title">Printers</h2>

      {/* Agent bar */}
      <div className={`mgr-agent-bar${connected ? ' connected' : ''}`} style={{ marginBottom: 20 }}>
        {connected
          ? `● Desktop agent: Connected · last seen ${lastSeen ?? 0} min ago`
          : 'Desktop agent: Not connected'}
      </div>

      {/* Desktop table */}
      <div className="mgr-desktop-only">
        <table className="mgr-table" style={{ width: '100%' }}>
          <thead>
            <tr>
              <th>Status</th>
              <th>Name</th>
              <th>Capabilities</th>
              <th>Queue</th>
              <th>Accept Jobs</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {printers.map(p => {
              const o    = p as Record<string, any>;
              const st   = resolveStatus(o);
              const offline = st === 'offline';
              const queueCnt = g(o, 'queueCount', 'queue_count', 0) as number;
              const nickName = (g(o, 'displayNameCustom', 'display_name_custom', null) as string | null)
                            || (g(o, 'displayName', 'display_name', '') as string)
                            || p.name;
              const osName   = p.name;
              const supColor = g(o, 'supportsColor',  'supports_color',  false) as boolean;
              const supDuplex= g(o, 'supportsDuplex', 'supports_duplex', false) as boolean;
              const accBw    = g(o, 'acceptsBw',      'accepts_bw',     true)  as boolean;
              const accColor = g(o, 'acceptsColor',   'accepts_color',  false) as boolean;
              const accDuplex= g(o, 'acceptsDouble',  'accepts_double', false) as boolean;
              const accepting= g(o, 'acceptingJobs',  'accepting_jobs', true)  as boolean;
              const minsAgo  = g(o, 'minutesSince',   'minutes_since',  null)  as number | null;

              return (
                <tr key={p.id} style={offline ? { background: '#fff7ed' } : {}}>
                  <td>
                    <span className={`mgr-status-dot ${st}`} style={{ marginRight: 6 }} />
                    <span style={{ textTransform: 'capitalize', fontWeight: 500 }}>
                      {st === 'online' ? 'Online' : st === 'idle' ? 'Idle' : 'Offline'}
                    </span>
                    {offline && minsAgo !== null && (
                      <div style={{ fontSize: 11, color: '#f59e0b', marginTop: 2 }}>
                        Not seen for {minsAgo >= 60 ? `${Math.floor(minsAgo / 60)}h` : `${minsAgo}m`}
                      </div>
                    )}
                  </td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{nickName}</div>
                    {nickName !== osName && (
                      <div style={{ fontSize: 11, color: '#94a3b8', fontFamily: 'monospace' }}>{osName}</div>
                    )}
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      {accBw    && <span className="mgr-chip">B&W</span>}
                      {accColor && <span className="mgr-chip">Color</span>}
                      {accDuplex && <span className="mgr-chip">Duplex</span>}
                      <span className="mgr-chip">A4</span>
                    </div>
                    {!supColor  && <div style={{ fontSize: 11, color: '#94a3b8' }}>B&W only printer</div>}
                    {!supDuplex && <div style={{ fontSize: 11, color: '#94a3b8' }}>Single-sided only</div>}
                  </td>
                  <td style={{ fontSize: 14 }}>
                    {queueCnt > 0 ? `${queueCnt} job${queueCnt !== 1 ? 's' : ''}` : 'Idle'}
                  </td>
                  <td>
                    {offline ? (
                      <span style={{ fontSize: 13, color: '#94a3b8' }}>Unavailable while offline</span>
                    ) : (
                      <label className="mgr-toggle-row" style={{ cursor: 'pointer' }}>
                        <div className="mgr-toggle">
                          <input
                            type="checkbox"
                            checked={accepting}
                            onChange={e => toggleAccepting(p, e.target.checked)}
                            style={{ opacity: 0, width: 0, height: 0, position: 'absolute' }}
                          />
                          <div className={`mgr-toggle-track${accepting ? ' on' : ''}`} />
                          <div className="mgr-toggle-thumb" />
                        </div>
                        <span style={{ fontSize: 13, marginLeft: 8 }}>{accepting ? 'On' : 'Off'}</span>
                      </label>
                    )}
                  </td>
                  <td>
                    <button className="mgr-btn mgr-btn-ghost mgr-btn-sm" onClick={() => openEdit(p)}>
                      Edit
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile cards */}
      <div className="mgr-mobile-only">
        {printers.map(p => {
          const o    = p as Record<string, any>;
          const st   = resolveStatus(o);
          const offline = st === 'offline';
          const queueCnt = g(o, 'queueCount', 'queue_count', 0) as number;
          const nickName = (g(o, 'displayNameCustom', 'display_name_custom', null) as string | null)
                        || (g(o, 'displayName', 'display_name', '') as string)
                        || p.name;
          const accBw    = g(o, 'acceptsBw',     'accepts_bw',    true)  as boolean;
          const accColor = g(o, 'acceptsColor',  'accepts_color', false) as boolean;
          const accepting= g(o, 'acceptingJobs', 'accepting_jobs', true) as boolean;

          return (
            <div key={p.id} className="mgr-mobile-card" style={{
              marginBottom: 12,
              ...(offline ? { borderColor: '#f59e0b', background: '#fff7ed' } : {}),
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className={`mgr-status-dot ${st}`} />
                  <strong>{nickName}</strong>
                </div>
                <button className="mgr-btn mgr-btn-ghost mgr-btn-sm" onClick={() => openEdit(p)}>
                  Edit
                </button>
              </div>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 8 }}>
                {accBw    && <span className="mgr-chip">B&W</span>}
                {accColor && <span className="mgr-chip">Color</span>}
                <span className="mgr-chip">A4</span>
              </div>
              <div style={{ fontSize: 13, color: '#64748b', marginTop: 6 }}>
                Queue: {queueCnt > 0 ? `${queueCnt} jobs` : 'Idle'}
              </div>
              <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
                {offline ? (
                  <span style={{ fontSize: 13, color: '#94a3b8' }}>Unavailable while offline</span>
                ) : (
                  <label className="mgr-toggle-row" style={{ cursor: 'pointer' }}>
                    <div className="mgr-toggle">
                      <input
                        type="checkbox"
                        checked={accepting}
                        onChange={e => toggleAccepting(p, e.target.checked)}
                        style={{ opacity: 0, width: 0, height: 0, position: 'absolute' }}
                      />
                      <div className={`mgr-toggle-track${accepting ? ' on' : ''}`} />
                      <div className="mgr-toggle-thumb" />
                    </div>
                    <span style={{ fontSize: 13, marginLeft: 8 }}>Accept jobs: {accepting ? 'On' : 'Off'}</span>
                  </label>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* ── Edit printer modal ──────────────────────────────────────────────── */}
      {editId !== null && editState !== null && (() => {
        const p  = printers.find(x => x.id === editId);
        if (!p) return null;
        const o  = p as Record<string, any>;
        const osName     = p.name;
        const supColor   = g(o, 'supportsColor',  'supports_color',  false) as boolean;
        const supDuplex  = g(o, 'supportsDuplex', 'supports_duplex', false) as boolean;
        const es = editState;

        return (
          <div className="mgr-modal-overlay" onClick={() => { setEditId(null); setEditState(null); }}>
            <div className="mgr-modal" onClick={e => e.stopPropagation()}>
              <div className="mgr-modal-header">
                <div className="mgr-modal-title">Edit printer</div>
                <button className="mgr-modal-close" onClick={() => { setEditId(null); setEditState(null); }}>×</button>
              </div>

              {/* Nickname */}
              <div className="mgr-modal-section">
                <div className="mgr-modal-label">Name shown to you</div>
                <input
                  style={{ width: '100%', padding: '8px 10px', border: '1px solid #e2e8f0', borderRadius: 6, fontSize: 14 }}
                  value={es.displayNameCustom}
                  placeholder={osName}
                  onChange={e => setEditState({ ...es, displayNameCustom: e.target.value })}
                />
                <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>OS name: {osName}</div>
              </div>

              {/* Use for */}
              <div className="mgr-modal-section">
                <div className="mgr-modal-label">Use this printer for</div>
                <label className="mgr-checkbox-label">
                  <input type="checkbox" checked={es.acceptsBw}
                    onChange={e => setEditState({ ...es, acceptsBw: e.target.checked })} />
                  B&W jobs
                </label>
                <label className="mgr-checkbox-label" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
                  <input type="checkbox" checked={es.acceptsColor} disabled={!supColor}
                    onChange={e => setEditState({ ...es, acceptsColor: e.target.checked })} />
                  Color jobs
                  {!supColor && <span style={{ fontSize: 11, color: '#94a3b8' }}>(not supported by this printer)</span>}
                </label>
              </div>

              {/* Print sides */}
              <div className="mgr-modal-section">
                <div className="mgr-modal-label">Print sides offered</div>
                <label className="mgr-checkbox-label">
                  <input type="checkbox" checked={es.acceptsSingle}
                    onChange={e => setEditState({ ...es, acceptsSingle: e.target.checked })} />
                  Single-sided
                </label>
                <label className="mgr-checkbox-label" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
                  <input type="checkbox" checked={es.acceptsDouble} disabled={!supDuplex}
                    onChange={e => setEditState({ ...es, acceptsDouble: e.target.checked })} />
                  Double-sided
                  {!supDuplex && <span style={{ fontSize: 11, color: '#94a3b8' }}>(duplex not supported)</span>}
                </label>
              </div>

              {/* Accept jobs */}
              <div className="mgr-modal-section">
                <div className="mgr-modal-label">Accept new jobs</div>
                <label className="mgr-toggle-row" style={{ cursor: 'pointer' }}>
                  <div className="mgr-toggle">
                    <input type="checkbox" checked={es.acceptingJobs}
                      onChange={e => setEditState({ ...es, acceptingJobs: e.target.checked })}
                      style={{ opacity: 0, width: 0, height: 0, position: 'absolute' }} />
                    <div className={`mgr-toggle-track${es.acceptingJobs ? ' on' : ''}`} />
                    <div className="mgr-toggle-thumb" />
                  </div>
                  <span style={{ fontSize: 13, marginLeft: 8 }}>
                    {es.acceptingJobs ? 'Accepting new orders' : 'Off — no new orders routed here'}
                  </span>
                </label>
                <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                  Off = no new orders go to this printer. Jobs already printing finish.
                </div>
              </div>

              <div className="mgr-modal-actions">
                <button className="mgr-btn mgr-btn-ghost" onClick={() => { setEditId(null); setEditState(null); }}>
                  Cancel
                </button>
                <button className="mgr-btn mgr-btn-primary" disabled={saving} onClick={() => saveEdit(p)}>
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
