import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { getFounderPx } from './api.js';
import Card from '../components/Card.jsx';
import ErrorState from '../components/ErrorState.jsx';
import GranularityPicker from '../components/GranularityPicker.jsx';
import { bucketLabel } from '../lib/ist.js';

// Product adoption and health (founder view). Numbers come from px_analytics_event and the account tables, across every account.
const BLUE = '#1f5fd0';
const BLUE_LIGHT = '#5d93ee';
const TONE = { Healthy: { bg: '#dff3e8', fg: '#1e7f4f' }, 'Needs Attention': { bg: '#fff0cc', fg: '#6b3f00' }, Inactive: { bg: '#fde0de', fg: '#9b1c1c' } };
const label = (key) => key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

function Kpi({ name, value }) {
  return <div className="kpi"><span className="num value">{value}</span><span className="label">{name}</span></div>;
}

function Chart({ title, aria, height = 240, children, note }) {
  return (
    <Card title={title} action={note ? <span className="aside">{note}</span> : null}>
      <div role="img" aria-label={aria} style={{ width: '100%', height }}><ResponsiveContainer>{children}</ResponsiveContainer></div>
    </Card>
  );
}

export default function ProductHealth() {
  const [unit, setUnit] = useState('month');
  const q = useQuery({ queryKey: ['plat-founder-px', unit], queryFn: () => getFounderPx(unit), placeholderData: keepPreviousData });
  if (q.isPending) return <div className="stack plat-stack"><h1 style={{ fontSize: 22 }}>Product</h1><div className="card" style={{ minHeight: 280 }} aria-busy="true" /></div>;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const funnel = d.funnel.map((s, i) => {
    const prev = i === 0 ? s.accounts : d.funnel[i - 1].accounts;
    return { ...s, drop: prev > 0 ? Math.round(((prev - s.accounts) / prev) * 100) : 0 };
  });
  const features = d.top_features.map((f) => ({ ...f, name: label(f.feature_key) }));

  return (
    <div className="stack plat-stack">
      <h1 style={{ fontSize: 22 }}>Product adoption and health</h1>
      <GranularityPicker value={unit} onChange={setUnit} />
      <div className="rep-kpis">
        <Kpi name="DAU (today)" value={d.active_users.dau} />
        <Kpi name="WAU (7 days)" value={d.active_users.wau} />
        <Kpi name="MAU (30 days)" value={d.active_users.mau} />
        <Kpi name="Accounts needing a nudge" value={d.health_counts['Needs Attention'] + d.health_counts.Inactive} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
        <Chart title={unit === 'day' ? 'DAU and WAU' : 'Active users'} note={`${{ day: 'last 30 days', month: 'last 12 months', year: 'last 5 years' }[unit]}, IST`} aria={`Area chart of active users by ${unit}`}>
          <AreaChart data={d.trend} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" />
            <XAxis dataKey="date" tickFormatter={bucketLabel} tickLine={false} axisLine={false} fontSize={12} minTickGap={24} />
            <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={12} />
            <Tooltip labelFormatter={bucketLabel} />
            <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
            {unit === 'day' ? <Area type="monotone" dataKey="wau" name="WAU" stroke={BLUE_LIGHT} fill={BLUE_LIGHT} fillOpacity={0.15} /> : null}
            {unit === 'day' ? <Area type="monotone" dataKey="dau" name="DAU" stroke={BLUE} fill={BLUE} fillOpacity={0.3} /> : <Area type="monotone" dataKey="active" name="Active users" stroke={BLUE} fill={BLUE} fillOpacity={0.3} />}
          </AreaChart>
        </Chart>

        <Chart title="Onboarding funnel" note="accounts that got this far" aria="Bar chart of accounts at each onboarding step">
          <BarChart data={funnel} layout="vertical" margin={{ top: 4, right: 56, left: 8, bottom: 0 }}>
            <CartesianGrid horizontal={false} strokeDasharray="3 3" />
            <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} fontSize={12} />
            <YAxis type="category" dataKey="step" width={132} tickLine={false} axisLine={false} fontSize={12} />
            <Tooltip formatter={(v, _n, p) => [`${v} accounts${p.payload.drop ? ` (${p.payload.drop}% dropped here)` : ''}`, '']} />
            <Bar dataKey="accounts" radius={[0, 4, 4, 0]} label={{ position: 'right', fontSize: 12, formatter: (v) => v }}>
              {funnel.map((s, i) => <Cell key={s.step} fill={i === 0 ? BLUE : BLUE_LIGHT} />)}
            </Bar>
          </BarChart>
        </Chart>

        <Chart title="Top adopted features" note="uses, last 30 days" aria="Bar chart of the most used features" height={Math.max(180, features.length * 30 + 20)}>
          <BarChart data={features} layout="vertical" margin={{ top: 4, right: 40, left: 8, bottom: 0 }}>
            <CartesianGrid horizontal={false} strokeDasharray="3 3" />
            <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} fontSize={12} />
            <YAxis type="category" dataKey="name" width={150} tickLine={false} axisLine={false} fontSize={12} />
            <Tooltip formatter={(v, _n, p) => [`${v} uses by ${p.payload.accounts} accounts`, '']} />
            <Bar dataKey="uses" fill={BLUE} radius={[0, 4, 4, 0]} label={{ position: 'right', fontSize: 12 }} />
          </BarChart>
        </Chart>
      </div>

      <Card title="Account health" action={<span className="aside">{d.health_counts.Healthy} healthy, {d.health_counts['Needs Attention']} need attention, {d.health_counts.Inactive} inactive</span>}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead>
              <tr style={{ textAlign: 'left' }}><th scope="col">Account</th><th scope="col">Health</th><th scope="col">Active days (14)</th><th scope="col">Last seen</th><th scope="col">Stuck at</th></tr>
            </thead>
            <tbody>
              {d.health.map((h) => (
                <tr key={h.account_id} style={{ borderTop: '1px solid #dce9fd' }}>
                  <td style={{ padding: '8px 8px 8px 0' }}>{h.name}</td>
                  <td><span className="badge" style={{ background: TONE[h.health].bg, color: TONE[h.health].fg }}>{h.health}</span></td>
                  <td className="num">{h.active_days_14}</td>
                  <td>{h.last_seen ? h.last_seen.slice(0, 10) : 'Never'}</td>
                  <td>{h.stuck_at || 'Done'}</td>
                </tr>
              ))}
              {d.health.length === 0 ? <tr><td colSpan={5} className="muted" style={{ padding: 12 }}>No accounts yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
