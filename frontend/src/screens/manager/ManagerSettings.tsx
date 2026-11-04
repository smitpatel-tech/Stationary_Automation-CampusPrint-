import { useState, useEffect, useRef, useCallback } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../../api';

// ─── Types ────────────────────────────────────────────────────────────────────
interface PricingRule {
  id?:          string;
  fromPage:     number;
  toPage:       number | null;
  sides:        'any' | 'single' | 'double';
  colour:       'any' | 'bw' | 'color';
  pricePerPage: number;
}

interface RazorpayInfo {
  configured:       boolean;
  keyId:            string | null;
  keyIdLast4:       string | null;
  hasSecret:        boolean;
  webhookConfigured: boolean;
}

// ─── Overlap detection ────────────────────────────────────────────────────────
function sidesOverlap(a: string, b: string) {
  if (a === 'any' || b === 'any') return true;
  return a === b;
}
function colourOverlap(a: string, b: string) {
  if (a === 'any' || b === 'any') return true;
  return a === b;
}
function pageRangesOverlap(
  a: { fromPage: number; toPage: number | null },
  b: { fromPage: number; toPage: number | null },
) {
  const aMax = a.toPage ?? Infinity;
  const bMax = b.toPage ?? Infinity;
  return a.fromPage <= bMax && b.fromPage <= aMax;
}
function detectOverlaps(rules: PricingRule[]): string[] {
  const warnings: string[] = [];
  for (let i = 0; i < rules.length; i++) {
    for (let j = i + 1; j < rules.length; j++) {
      if (
        pageRangesOverlap(rules[i], rules[j]) &&
        sidesOverlap(rules[i].sides, rules[j].sides) &&
        colourOverlap(rules[i].colour, rules[j].colour)
      ) {
        warnings.push(`Rule ${i + 1} and Rule ${j + 1} may overlap.`);
      }
    }
  }
  return warnings;
}

// ─── QR download helper ───────────────────────────────────────────────────────
function downloadQR(shopCode: string) {
  const svgEl = document.getElementById('shop-qr-svg');
  if (!svgEl) return;
  const svgData = new XMLSerializer().serializeToString(svgEl);
  const canvas  = document.createElement('canvas');
  canvas.width  = 300;
  canvas.height = 300;
  const ctx     = canvas.getContext('2d');
  if (!ctx) return;
  const img     = new Image();
  img.onload = () => {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 300, 300);
    ctx.drawImage(img, 0, 0, 300, 300);
    const a = document.createElement('a');
    a.download = `campusprint-${shopCode}.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
  };
  img.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svgData)))}`;
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function ManagerSettings({
  slug,
  shopCode,
  onPausedChange,
}: {
  slug:           string;
  shopCode:       string;
  onPausedChange?: (paused: boolean) => void;
}) {
  // ── Settings state ──────────────────────────────────────────────────────
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [loading,  setLoading]  = useState(true);
  const [saving,   setSaving]   = useState(false);
  const [saved,    setSaved]    = useState(false);

  // ── Razorpay state ──────────────────────────────────────────────────────
  const [rzp,            setRzp]            = useState<RazorpayInfo | null>(null);
  const [rzpKeyId,       setRzpKeyId]       = useState('');
  const [rzpSecret,      setRzpSecret]      = useState('');
  const [rzpShowSecret,  setRzpShowSecret]  = useState(false);
  const [rzpChanged,     setRzpChanged]     = useState(false);

  // ── Pricing rules state ─────────────────────────────────────────────────
  const [rules,       setRules]       = useState<PricingRule[]>([]);
  const [defaultBw,   setDefaultBw]   = useState('');
  const [defaultColor,setDefaultColor]= useState('');
  const [editDefaults,setEditDefaults]= useState(false);
  const overlaps = detectOverlaps(rules);

  // ── Agent pairing state ──────────────────────────────────────────────────
  const [pairingCode,    setPairingCode]    = useState<string | null>(null);
  const [pairingLoading, setPairingLoading] = useState(false);
  const [copiedCode,     setCopiedCode]     = useState(false);

  async function generatePairingCode() {
    setPairingLoading(true);
    try {
      const res = await api.post<{ code: string }>(`/api/shops/${slug}/pairing-codes`, {});
      setPairingCode(res.code);
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setPairingLoading(false);
    }
  }

  const qrUrl = `${window.location.origin}/?shop=${shopCode || slug}`;

  // ── Fetch all ───────────────────────────────────────────────────────────
  const fetchAll = useCallback(async () => {
    if (!slug) return;
    setLoading(true);
    try {
      const [s, rzpRes, prRes] = await Promise.all([
        api.get<Record<string, string>>(`/api/shops/${slug}/settings`),
        api.get<RazorpayInfo>(`/api/shops/${slug}/razorpay`).catch(() => null),
        api.get<{ rules: PricingRule[]; defaultBw: number; defaultColor: number }>(
          `/api/shops/${slug}/pricing-rules`,
        ).catch(() => null),
      ]);
      setSettings(s);
      if (rzpRes) {
        setRzp(rzpRes);
        setRzpKeyId(rzpRes.keyId ?? '');
      }
      if (prRes) {
        setRules(prRes.rules ?? []);
        setDefaultBw(String(prRes.defaultBw ?? ''));
        setDefaultColor(String(prRes.defaultColor ?? ''));
      }
    } catch (e) { console.error(e); }
    finally { setLoading(false); }
  }, [slug]);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  // ── Helpers ─────────────────────────────────────────────────────────────
  const set = (key: string, value: string) => setSettings(s => ({ ...s, [key]: value }));

  function updateRule(idx: number, patch: Partial<PricingRule>) {
    setRules(rs => rs.map((r, i) => i === idx ? { ...r, ...patch } : r));
  }
  function addRule() {
    setRules(rs => [...rs, { fromPage: 1, toPage: null, sides: 'any', colour: 'any', pricePerPage: 1 }]);
  }
  function removeRule(idx: number) {
    setRules(rs => rs.filter((_, i) => i !== idx));
  }

  // ── Save ────────────────────────────────────────────────────────────────
  async function handleSave() {
    setSaving(true);
    setSaved(false);
    try {
      // 1. Settings
      await api.post(`/api/shops/${slug}/settings`, {
        shop_name:            settings.shop_name || '',
        enable_gateway:       settings.enable_gateway || 'false',
        enable_upi:           settings.enable_upi || 'false',
        enable_pay_on_desk:   settings.enable_pay_on_desk || 'false',
        shop_upi_id:          settings.shop_upi_id || '',
        paused:               settings.paused || 'false',
        price_bw_per_page:    defaultBw || settings.price_bw_per_page || '1',
        price_color_per_page: defaultColor || settings.price_color_per_page || '5',
      });

      // 2. Razorpay (if changed)
      if (rzpChanged && (rzpKeyId || rzpSecret)) {
        const body: Record<string, string> = {};
        if (rzpKeyId)    body.keyId     = rzpKeyId;
        if (rzpSecret)   body.keySecret = rzpSecret;
        await api.post(`/api/shops/${slug}/razorpay`, body);
        setRzpChanged(false);
        setRzpSecret('');
        setRzpShowSecret(false);
        await api.get<RazorpayInfo>(`/api/shops/${slug}/razorpay`)
          .then(setRzp).catch(() => {});
      }

      // 3. Pricing rules
      const cleanRules = rules.map(r => ({
        fromPage:     Number(r.fromPage),
        toPage:       r.toPage ? Number(r.toPage) : null,
        sides:        r.sides,
        colour:       r.colour,
        pricePerPage: Number(r.pricePerPage),
      }));
      await api.post(`/api/shops/${slug}/pricing-rules`, { rules: cleanRules });

      onPausedChange?.(settings.paused === 'true');
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <div style={{ padding: 32, color: '#94a3b8' }}>Loading settings…</div>;

  const enableGateway = settings.enable_gateway === 'true';
  const enableUpi     = settings.enable_upi     === 'true';

  return (
    <div>
      <h2 className="mgr-page-title">Settings</h2>

      <div className="mgr-settings-grid">
        {/* ─── Section A: Shop Settings ──────────────────────────────────── */}
        <div>
          <div className="mgr-card" style={{ marginBottom: 20 }}>
            <div className="mgr-card-title" style={{ marginBottom: 16 }}>Shop Settings</div>

            {/* Shop name */}
            <div className="mgr-form-group">
              <label>Shop name</label>
              <input
                value={settings.shop_name || ''}
                onChange={e => set('shop_name', e.target.value)}
                placeholder="Your shop name"
              />
            </div>

            {/* Payment methods */}
            <div className="mgr-form-group">
              <label>Payment methods</label>
              <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label className="mgr-checkbox-label">
                  <input type="checkbox" checked={enableGateway}
                    onChange={e => set('enable_gateway', e.target.checked ? 'true' : 'false')} />
                  Online Gateway (Razorpay)
                </label>
                <label className="mgr-checkbox-label">
                  <input type="checkbox" checked={enableUpi}
                    onChange={e => set('enable_upi', e.target.checked ? 'true' : 'false')} />
                  Direct UPI (manager confirms manually)
                </label>
                <label className="mgr-checkbox-label">
                  <input type="checkbox" checked={settings.enable_pay_on_desk === 'true'}
                    onChange={e => set('enable_pay_on_desk', e.target.checked ? 'true' : 'false')} />
                  Pay on Desk (manager confirms before print)
                </label>
              </div>
            </div>

            {/* Razorpay keys */}
            {enableGateway && (
              <div className="mgr-razorpay-box" style={{ marginBottom: 12 }}>
                <div className="mgr-razorpay-title">Razorpay Keys</div>
                <div className="mgr-form-group" style={{ marginTop: 8 }}>
                  <label>Key ID</label>
                  <input
                    value={rzpKeyId}
                    placeholder={rzp?.configured ? `rzp_live_...${rzp.keyIdLast4 ?? ''}` : 'rzp_live_...'}
                    onChange={e => { setRzpKeyId(e.target.value); setRzpChanged(true); }}
                  />
                </div>
                <div className="mgr-form-group">
                  <label>Key Secret</label>
                  <div className="mgr-secret-row">
                    {rzpShowSecret ? (
                      <input
                        type="text"
                        value={rzpSecret}
                        placeholder="Paste new secret here"
                        onChange={e => { setRzpSecret(e.target.value); setRzpChanged(true); }}
                        autoFocus
                      />
                    ) : (
                      <input
                        type="password"
                        value={rzp?.hasSecret ? '••••••••••••••••' : ''}
                        readOnly
                        style={{ color: '#94a3b8' }}
                      />
                    )}
                    <button
                      type="button"
                      className="mgr-btn mgr-btn-ghost mgr-btn-sm"
                      style={{ marginLeft: 8, whiteSpace: 'nowrap' }}
                      onClick={() => { setRzpShowSecret(v => !v); if (!rzpShowSecret) setRzpSecret(''); }}
                    >
                      {rzpShowSecret ? 'Cancel' : 'Replace'}
                    </button>
                  </div>
                  <div className="mgr-secret-note">
                    The secret is stored securely and never shown again after saving.
                  </div>
                </div>
              </div>
            )}

            {/* UPI ID */}
            {enableUpi && (
              <div className="mgr-form-group">
                <label>Shop UPI ID</label>
                <input
                  value={settings.shop_upi_id || ''}
                  onChange={e => set('shop_upi_id', e.target.value)}
                  placeholder="e.g. yourshop@sbi"
                />
              </div>
            )}

            {/* Pause shop */}
            <div className="mgr-form-group">
              <label>Pause shop</label>
              <label className="mgr-toggle-row" style={{ cursor: 'pointer', marginTop: 8 }}>
                <div className="mgr-toggle">
                  <input
                    type="checkbox"
                    checked={settings.paused === 'true'}
                    onChange={e => set('paused', e.target.checked ? 'true' : 'false')}
                    style={{ opacity: 0, width: 0, height: 0, position: 'absolute' }}
                  />
                  <div className={`mgr-toggle-track${settings.paused === 'true' ? ' on' : ''}`} />
                  <div className="mgr-toggle-thumb" />
                </div>
                <span style={{ fontSize: 13, marginLeft: 8, color: '#64748b' }}>
                  {settings.paused === 'true' ? 'Shop is CLOSED — students cannot place orders' : 'Shop is OPEN'}
                </span>
              </label>
            </div>
          </div>
        </div>

        {/* ─── Section B: Share Your Shop ────────────────────────────────── */}
        <div>
          <div className="mgr-card" style={{ marginBottom: 20 }}>
            <div className="mgr-card-title" style={{ marginBottom: 16 }}>Share Your Shop</div>

            {/* Store code */}
            <div className="mgr-store-code-row">
              <div>
                <div style={{ fontSize: 13, color: '#64748b', marginBottom: 4 }}>Store code</div>
                <div className="mgr-store-code">{shopCode || slug}</div>
              </div>
              <button
                type="button"
                className="mgr-btn mgr-btn-ghost mgr-btn-sm"
                onClick={() => navigator.clipboard.writeText(shopCode || slug).catch(() => {})}
              >
                Copy code
              </button>
            </div>

            {/* QR code */}
            <div className="mgr-qr-area">
              <QRCodeSVG
                id="shop-qr-svg"
                value={qrUrl}
                size={200}
                level="M"
                includeMargin
              />
              <div className="mgr-qr-caption">
                Scan to print at CampusPrint — {shopCode || slug}
              </div>
            </div>

            {/* QR actions */}
            <div className="mgr-qr-actions">
              <button
                type="button"
                className="mgr-btn mgr-btn-ghost mgr-btn-sm"
                onClick={() => downloadQR(shopCode || slug)}
              >
                Download QR (PNG)
              </button>
              <button
                type="button"
                className="mgr-btn mgr-btn-ghost mgr-btn-sm"
                onClick={() => navigator.clipboard.writeText(qrUrl).catch(() => {})}
              >
                Copy link
              </button>
            </div>
          </div>

          {/* ─── Desktop Print Agent Card ──────────────────────────────────── */}
          <div className="mgr-card" style={{ marginBottom: 20 }}>
            <div className="mgr-card-title" style={{ marginBottom: 8 }}>Desktop Print Agent</div>
            <div style={{ fontSize: 13, color: '#64748b', marginBottom: 14 }}>
              Link your shop PC. The desktop agent automatically manages and prints to all physical printers plugged into that PC.
            </div>

            {pairingCode ? (
              <div style={{
                background: '#f8fafc',
                border: '1.5px solid #cbd5e1',
                borderRadius: 8,
                padding: '16px',
                textAlign: 'center',
              }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', letterSpacing: '1px', marginBottom: 6 }}>
                  ONE-TIME PAIRING CODE (VALID 15 MINS)
                </div>
                <div style={{
                  fontSize: 28,
                  fontWeight: 800,
                  fontFamily: 'monospace',
                  letterSpacing: '4px',
                  color: '#1e293b',
                  marginBottom: 10,
                }}>
                  {pairingCode}
                </div>
                <div style={{ display: 'flex', justifyContent: 'center', gap: 10 }}>
                  <button
                    type="button"
                    className="mgr-btn mgr-btn-ghost mgr-btn-sm"
                    onClick={() => {
                      navigator.clipboard.writeText(pairingCode).catch(() => {});
                      setCopiedCode(true);
                      setTimeout(() => setCopiedCode(false), 2000);
                    }}
                  >
                    {copiedCode ? '✓ Copied' : 'Copy code'}
                  </button>
                  <button
                    type="button"
                    className="mgr-btn mgr-btn-primary mgr-btn-sm"
                    onClick={generatePairingCode}
                    disabled={pairingLoading}
                  >
                    {pairingLoading ? 'Generating…' : 'Generate new'}
                  </button>
                </div>
                <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 10 }}>
                  Enter this code in the CampusPrint desktop app on your shop PC. Connecting a new PC automatically replaces any previous one.
                </div>
              </div>
            ) : (
              <div>
                <button
                  type="button"
                  className="mgr-btn mgr-btn-primary"
                  onClick={generatePairingCode}
                  disabled={pairingLoading}
                >
                  {pairingLoading ? 'Generating…' : 'Pair Desktop PC'}
                </button>
                <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 8 }}>
                  Generates an 8-character code to link the shop's Windows PC.
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ─── Section C: Pricing Rules (full width) ──────────────────────── */}
      <div className="mgr-razorpay-box" style={{ marginBottom: 24 }}>
        <div className="mgr-razorpay-title" style={{ marginBottom: 4 }}>Pricing Rules</div>
        <div style={{ fontSize: 13, color: '#64748b', marginBottom: 16 }}>
          Set custom per-page prices by page count range, sides, and colour. If no rule matches, the defaults below apply.
        </div>

        {/* Overlap warning */}
        {overlaps.length > 0 && (
          <div style={{ background: '#fef9c3', border: '1px solid #fde047', borderRadius: 8, padding: '10px 14px', marginBottom: 14, fontSize: 13, color: '#713f12' }}>
            ⚠️ Possible overlap detected: {overlaps.join(' ')}
          </div>
        )}

        {/* Rules table */}
        {rules.length > 0 && (
          <table className="mgr-rules-table" style={{ width: '100%', marginBottom: 12 }}>
            <thead>
              <tr>
                <th>From page</th>
                <th>To page</th>
                <th>Sides</th>
                <th>Colour</th>
                <th>₹ / page</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r, i) => (
                <tr key={i}>
                  <td>
                    <input type="number" min={1} value={r.fromPage}
                      style={{ width: 70, padding: '4px 6px', border: '1px solid #e2e8f0', borderRadius: 4 }}
                      onChange={e => updateRule(i, { fromPage: Number(e.target.value) })} />
                  </td>
                  <td>
                    <input type="number" min={1} value={r.toPage ?? ''}
                      placeholder="∞"
                      style={{ width: 70, padding: '4px 6px', border: '1px solid #e2e8f0', borderRadius: 4 }}
                      onChange={e => updateRule(i, { toPage: e.target.value ? Number(e.target.value) : null })} />
                  </td>
                  <td>
                    <select value={r.sides} style={{ padding: '4px 6px', border: '1px solid #e2e8f0', borderRadius: 4 }}
                      onChange={e => updateRule(i, { sides: e.target.value as PricingRule['sides'] })}>
                      <option value="any">Any</option>
                      <option value="single">Single</option>
                      <option value="double">Double</option>
                    </select>
                  </td>
                  <td>
                    <select value={r.colour} style={{ padding: '4px 6px', border: '1px solid #e2e8f0', borderRadius: 4 }}
                      onChange={e => updateRule(i, { colour: e.target.value as PricingRule['colour'] })}>
                      <option value="any">Any</option>
                      <option value="bw">B&W</option>
                      <option value="color">Color</option>
                    </select>
                  </td>
                  <td>
                    <input type="number" min={0} step={0.5} value={r.pricePerPage}
                      style={{ width: 80, padding: '4px 6px', border: '1px solid #e2e8f0', borderRadius: 4 }}
                      onChange={e => updateRule(i, { pricePerPage: Number(e.target.value) })} />
                  </td>
                  <td>
                    <button type="button" className="mgr-btn mgr-btn-danger mgr-btn-sm"
                      onClick={() => removeRule(i)}>×</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <button type="button" className="mgr-btn mgr-btn-ghost mgr-btn-sm" onClick={addRule}>
          + Add rule
        </button>

        {/* Defaults */}
        <div className="mgr-rules-default-row" style={{ marginTop: 16 }}>
          {editDefaults ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 500 }}>Defaults:</span>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14 }}>
                B&W ₹
                <input type="number" min={0} step={0.5} value={defaultBw}
                  style={{ width: 70, padding: '4px 6px', border: '1px solid #e2e8f0', borderRadius: 4 }}
                  onChange={e => { setDefaultBw(e.target.value); set('price_bw_per_page', e.target.value); }} />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14 }}>
                Color ₹
                <input type="number" min={0} step={0.5} value={defaultColor}
                  style={{ width: 70, padding: '4px 6px', border: '1px solid #e2e8f0', borderRadius: 4 }}
                  onChange={e => { setDefaultColor(e.target.value); set('price_color_per_page', e.target.value); }} />
              </label>
              <button type="button" className="mgr-btn mgr-btn-ghost mgr-btn-sm" onClick={() => setEditDefaults(false)}>
                Done
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 14, color: '#475569' }}>
                If no rule matches, use default: B&W ₹{defaultBw || settings.price_bw_per_page || '?'} · Color ₹{defaultColor || settings.price_color_per_page || '?'} per page
              </span>
              <button type="button" className="mgr-btn mgr-btn-ghost mgr-btn-sm" onClick={() => setEditDefaults(true)}>
                Edit defaults
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ─── Save button ─────────────────────────────────────────────────── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
        <button
          type="button"
          className="mgr-btn mgr-btn-primary"
          disabled={saving}
          onClick={handleSave}
        >
          {saving ? 'Saving…' : 'Save Settings'}
        </button>
        {saved && <span style={{ color: '#10b981', fontWeight: 600, fontSize: 14 }}>✓ Saved!</span>}
      </div>
    </div>
  );
}
