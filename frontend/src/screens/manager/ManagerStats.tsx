import { useState, useEffect, useCallback } from 'react';
import { api } from '../../api';

// ─── Types ────────────────────────────────────────────────────────────────────
interface BaseStats {
  totalOrders:      number;
  totalRevenue:     number;
  totalPages:       number;
  totalRevenueMonth?: number;
  byPaymentMethod:  { method: string; cnt: number; rev: number }[];
  byPrinter:        { printer: string; cnt: number; rev: number }[];
  dailyRevenue?:    { date: string; revenue: number }[];
  colourSplit?:     { bw: number; color: number };
  monthlyRevenue?:  { month: number; revenue: number }[];
}

const MONTH_LABELS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

// ─── Bar chart (SVG) ─────────────────────────────────────────────────────────
function BarChart({
  data,
  currentIdx,
  labelKey,
  valueKey,
}: {
  data:       Record<string, any>[];
  currentIdx: number;
  labelKey:   string;
  valueKey:   string;
}) {
  if (!data.length) return <div style={{ color: '#94a3b8', padding: 24, textAlign: 'center' }}>No data</div>;

  const W      = 360;
  const H      = 160;
  const PAD_B  = 28;
  const PAD_T  = 20;
  const chartH = H - PAD_B - PAD_T;
  const n      = data.length;
  const barW   = Math.max(6, Math.floor((W - 8) / n) - 4);
  const gap    = Math.floor((W - 8) / n);
  const maxVal = Math.max(...data.map(d => Number(d[valueKey] ?? 0)), 1);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', maxWidth: W, display: 'block' }}>
      {data.map((d, i) => {
        const val = Number(d[valueKey] ?? 0);
        const bh  = Math.max(2, (val / maxVal) * chartH);
        const x   = 4 + i * gap + (gap - barW) / 2;
        const y   = PAD_T + chartH - bh;
        const isCurrent = i === currentIdx;
        return (
          <g key={i}>
            <rect
              x={x} y={y} width={barW} height={bh}
              rx={3}
              fill={isCurrent ? '#1e293b' : '#94a3b8'}
            />
            {/* Label below */}
            <text
              x={x + barW / 2} y={H - 6}
              textAnchor="middle"
              fontSize={9}
              fill="#64748b"
            >
              {String(d[labelKey]).slice(0, 3)}
            </text>
            {/* Value above bar (only if bar is tall enough) */}
            {bh > 20 && (
              <text
                x={x + barW / 2} y={y - 3}
                textAnchor="middle"
                fontSize={8}
                fill={isCurrent ? '#1e293b' : '#64748b'}
              >
                {val >= 1000 ? `${(val / 1000).toFixed(1)}k` : val > 0 ? val.toFixed(0) : ''}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

// ─── Donut chart (SVG) ───────────────────────────────────────────────────────
function DonutChart({ bw, color }: { bw: number; color: number }) {
  const total = bw + color;
  const cx    = 90;
  const cy    = 90;
  const r     = 60;
  const sw    = 26;
  const circ  = 2 * Math.PI * r;

  if (total === 0) {
    return (
      <div style={{ textAlign: 'center', color: '#94a3b8', padding: 40 }}>
        No data for this month
      </div>
    );
  }

  const bwFrac    = bw / total;
  const colorFrac = color / total;
  const bwDash    = bwFrac * circ;
  const colorDash = colorFrac * circ;

  return (
    <div className="mgr-donut-wrap">
      <svg viewBox="0 0 180 180" style={{ width: 180, height: 180, flexShrink: 0 }}>
        {/* Background */}
        <circle cx={cx} cy={cy} r={r} fill="none" stroke="#f1f5f9" strokeWidth={sw} />
        {/* B&W arc */}
        <circle
          cx={cx} cy={cy} r={r}
          fill="none" stroke="#1e293b" strokeWidth={sw}
          strokeDasharray={`${bwDash} ${circ - bwDash}`}
          strokeDashoffset={circ / 4}
          style={{ transition: 'stroke-dasharray 0.4s' }}
        />
        {/* Color arc */}
        <circle
          cx={cx} cy={cy} r={r}
          fill="none" stroke="#94a3b8" strokeWidth={sw}
          strokeDasharray={`${colorDash} ${circ - colorDash}`}
          strokeDashoffset={circ / 4 - bwDash}
          style={{ transition: 'stroke-dasharray 0.4s' }}
        />
        {/* Center text */}
        <text x={cx} y={cy - 8} textAnchor="middle" fontSize={11} fill="#64748b">Total</text>
        <text x={cx} y={cy + 10} textAnchor="middle" fontSize={14} fontWeight="700" fill="#1e293b">
          ₹{total >= 1000 ? `${(total / 1000).toFixed(1)}k` : total.toFixed(0)}
        </text>
      </svg>

      <div className="mgr-donut-legend">
        <div className="mgr-legend-row">
          <span className="mgr-legend-dot" style={{ background: '#1e293b' }} />
          <span>B&amp;W</span>
          <span style={{ marginLeft: 'auto', fontWeight: 600 }}>₹{bw.toFixed(0)}</span>
          <span style={{ color: '#94a3b8', marginLeft: 8 }}>({(bwFrac * 100).toFixed(0)}%)</span>
        </div>
        <div className="mgr-legend-row">
          <span className="mgr-legend-dot" style={{ background: '#94a3b8' }} />
          <span>Color</span>
          <span style={{ marginLeft: 'auto', fontWeight: 600 }}>₹{color.toFixed(0)}</span>
          <span style={{ color: '#94a3b8', marginLeft: 8 }}>({(colorFrac * 100).toFixed(0)}%)</span>
        </div>
      </div>
    </div>
  );
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function ManagerStats({ slug }: { slug: string }) {
  const currentYear  = new Date().getFullYear();
  const currentMonth = new Date().getMonth(); // 0-indexed

  const [selectedYear, setSelectedYear] = useState(currentYear);
  const [barMode, setBarMode]           = useState<'monthly' | 'daily'>('monthly');
  const [stats,   setStats]             = useState<BaseStats | null>(null);
  const [loading, setLoading]           = useState(true);

  const fetchStats = useCallback(async () => {
    if (!slug) return;
    try {
      // Fetch base + month stats together; year stats separate
      const [base, yearData] = await Promise.all([
        api.get<BaseStats>(`/api/shops/${slug}/stats?range=month`),
        api.get<BaseStats>(`/api/shops/${slug}/stats?range=year&year=${selectedYear}`),
      ]);
      setStats({
        ...base,
        monthlyRevenue: yearData.monthlyRevenue ?? [],
        totalRevenueMonth: base.totalRevenueMonth ?? yearData.totalRevenueMonth,
      });
    } catch (e) { console.error(e); }
    finally { setLoading(false); }
  }, [slug, selectedYear]);

  useEffect(() => { fetchStats(); }, [fetchStats]);

  if (loading) return <div style={{ padding: 32, color: '#94a3b8', textAlign: 'center' }}>Loading stats…</div>;
  if (!stats)  return null;

  // ── Bar chart data ──────────────────────────────────────────────────────
  const monthlyData = (stats.monthlyRevenue ?? []).map(m => ({
    label:   MONTH_LABELS[m.month - 1] ?? `M${m.month}`,
    revenue: Number(m.revenue ?? 0),
  }));
  // Pad to 12 months
  const monthlyFull = Array.from({ length: 12 }, (_, i) => {
    const found = monthlyData.find((_, idx) =>
      (stats.monthlyRevenue ?? [])[idx]?.month === i + 1);
    return found ?? { label: MONTH_LABELS[i], revenue: 0 };
  });

  const dailyData = (stats.dailyRevenue ?? []).map(d => ({
    label:   String(new Date(d.date).getDate()),
    revenue: Number(d.revenue ?? 0),
  }));
  const currentDayIdx = new Date().getDate() - 1;

  const barData     = barMode === 'monthly' ? monthlyFull : dailyData;
  const currentIdx  = barMode === 'monthly' ? currentMonth : currentDayIdx;

  // ── Colour split ────────────────────────────────────────────────────────
  const bw    = Number(stats.colourSplit?.bw ?? 0);
  const color = Number(stats.colourSplit?.color ?? 0);

  const METHOD_LABELS: Record<string, string> = {
    direct_upi:  'Direct UPI',
    pay_on_desk: 'Pay on Desk',
    gateway:     'Online Gateway',
  };

  return (
    <div>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
        <h2 className="mgr-page-title" style={{ margin: 0 }}>Stats</h2>
        <select
          value={selectedYear}
          onChange={e => setSelectedYear(Number(e.target.value))}
          style={{ padding: '6px 10px', border: '1px solid #e2e8f0', borderRadius: 6, fontSize: 14 }}
        >
          {[-2, -1, 0, 1].map(offset => (
            <option key={offset} value={currentYear + offset}>{currentYear + offset}</option>
          ))}
        </select>
      </div>

      {/* Stat cards */}
      <div className="mgr-stat-grid" style={{ marginBottom: 24 }}>
        <div className="mgr-stat-box">
          <div className="mgr-stat-lbl">Revenue today</div>
          <div className="mgr-stat-val">₹{Number(stats.totalRevenue ?? 0).toFixed(0)}</div>
        </div>
        <div className="mgr-stat-box">
          <div className="mgr-stat-lbl">Orders today</div>
          <div className="mgr-stat-val">{stats.totalOrders ?? 0}</div>
        </div>
        <div className="mgr-stat-box">
          <div className="mgr-stat-lbl">Pages today</div>
          <div className="mgr-stat-val">{stats.totalPages ?? 0}</div>
        </div>
        <div className="mgr-stat-box">
          <div className="mgr-stat-lbl">Revenue this month</div>
          <div className="mgr-stat-val">₹{Number(stats.totalRevenueMonth ?? 0).toFixed(0)}</div>
        </div>
      </div>

      {/* Charts row */}
      <div className="mgr-settings-grid" style={{ marginBottom: 24 }}>
        {/* Revenue bar chart */}
        <div className="mgr-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <div className="mgr-card-title" style={{ margin: 0 }}>Revenue by {barMode === 'monthly' ? 'month' : 'day'}</div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className={`mgr-btn mgr-btn-sm ${barMode === 'monthly' ? 'mgr-btn-primary' : 'mgr-btn-ghost'}`}
                onClick={() => setBarMode('monthly')}
              >Monthly</button>
              <button
                className={`mgr-btn mgr-btn-sm ${barMode === 'daily' ? 'mgr-btn-primary' : 'mgr-btn-ghost'}`}
                onClick={() => setBarMode('daily')}
              >Daily</button>
            </div>
          </div>
          <div className="mgr-bar-chart">
            <BarChart
              data={barData}
              currentIdx={currentIdx}
              labelKey="label"
              valueKey="revenue"
            />
          </div>
          <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 8 }}>
            Dark bar = current {barMode === 'monthly' ? 'month' : 'day'} so far
          </div>
        </div>

        {/* Donut chart */}
        <div className="mgr-card">
          <div className="mgr-card-title" style={{ marginBottom: 14 }}>Color vs B&amp;W revenue (this month)</div>
          <DonutChart bw={bw} color={color} />
        </div>
      </div>

      {/* Breakdown tables */}
      <div className="mgr-settings-grid">
        <div className="mgr-card">
          <div className="mgr-card-title" style={{ marginBottom: 12 }}>By payment method (today)</div>
          <table className="mgr-table" style={{ width: '100%' }}>
            <thead><tr><th>Method</th><th>Orders</th><th>Revenue</th></tr></thead>
            <tbody>
              {!stats.byPaymentMethod?.length ? (
                <tr><td colSpan={3} style={{ color: '#94a3b8' }}>No data yet today</td></tr>
              ) : stats.byPaymentMethod.map(row => (
                <tr key={row.method}>
                  <td>{METHOD_LABELS[row.method] ?? String(row.method).replace('_', ' ')}</td>
                  <td>{row.cnt ?? 0}</td>
                  <td>₹{Number(row.rev ?? 0).toFixed(0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mgr-card">
          <div className="mgr-card-title" style={{ marginBottom: 12 }}>By printer (today)</div>
          <table className="mgr-table" style={{ width: '100%' }}>
            <thead><tr><th>Printer</th><th>Orders</th><th>Revenue</th></tr></thead>
            <tbody>
              {!stats.byPrinter?.length ? (
                <tr><td colSpan={3} style={{ color: '#94a3b8' }}>No data yet today</td></tr>
              ) : stats.byPrinter.map(row => (
                <tr key={row.printer}>
                  <td>{row.printer}</td>
                  <td>{row.cnt ?? 0}</td>
                  <td>₹{Number(row.rev ?? 0).toFixed(0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
