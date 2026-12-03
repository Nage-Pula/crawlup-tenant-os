import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { getAnalyticsSummary } from '../api/properties.js';
import { formatPaise } from '../lib/money.js';
import { bucketLabel } from '../lib/ist.js';
import GranularityPicker from '../components/GranularityPicker.jsx';
import Card from '../components/Card.jsx';

// Owner graphs (recharts, its own chunk): rent collected vs pending by day (30), month (6, the default) or year (5), in IST, and the occupancy rate.
// Collected is the part of a month's charges that payments have covered; pending is the rest of that month's charges.
const BLUE = '#1f5fd0';
const AMBER = '#f2b53c';
const GREY = '#dce9fd';
const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
const rupeesShort = (paise) => `₹${compact.format(paise / 100)}`;
const GRID = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 };

function RentTooltip({ active, payload, label }) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0].payload;
  return (
    <div className="card" style={{ padding: '8px 12px', fontSize: 13 }}>
      <strong>{label}</strong>
      <div>Collected: {formatPaise(row.collected_paise)}</div>
      <div>Pending: {formatPaise(row.pending_paise)}</div>
    </div>
  );
}

export default function OwnerGraphs({ scope }) {
  const [unit, setUnit] = useState('month');
  const q = useQuery({ queryKey: ['analytics-summary', scope, unit], queryFn: () => getAnalyticsSummary(scope, unit), enabled: Boolean(scope), placeholderData: keepPreviousData });
  if (q.isPending) return <div className="card" style={{ minHeight: 260 }} aria-busy="true" />;
  if (q.isError) return null; // the graphs are an extra: the rest of the dashboard carries on without them
  const { rent_series: series, occupancy, verification } = q.data;
  const data = series.map((r) => ({ ...r, label: bucketLabel(r.bucket || r.month), full: r.bucket || r.month }));
  const empty = series.every((r) => r.due_paise === 0);
  const span = { day: 'last 30 days', month: 'last 6 months', year: 'last 5 years' }[unit];
  const decided = verification.verified + verification.pending + verification.rejected;

  return (
    <div className="stack">
    <GranularityPicker value={unit} onChange={setUnit} />
    <div style={GRID}>
      <Card title="Rent collected vs pending" action={<span className="aside">{span}, IST</span>}>
        {empty ? <p className="muted">No rent has been charged in the {span}.</p> : (
          <div role="img" aria-label={`Stacked bars of rent collected and rent pending by ${unit}, ${span}`} style={{ width: '100%', height: 240 }}>
            <ResponsiveContainer>
              <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} strokeDasharray="3 3" />
                <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} minTickGap={unit === 'day' ? 16 : 4} interval="preserveStartEnd" />
                <YAxis tickFormatter={rupeesShort} tickLine={false} axisLine={false} fontSize={12} width={52} />
                <Tooltip content={<RentTooltip />} cursor={{ fill: 'rgba(31,95,208,0.06)' }} />
                <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="collected_paise" name="Collected" stackId="rent" fill={BLUE} />
                <Bar dataKey="pending_paise" name="Pending" stackId="rent" fill={AMBER} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>

      <Card title="Occupancy rate" action={<span className="aside">{occupancy.occupied} of {occupancy.total} taken</span>}>
        {occupancy.total === 0 ? <p className="muted">Add a room or unit to see occupancy.</p> : (
          <>
            <div role="img" aria-label={`Occupancy ${occupancy.percent} percent`} style={{ position: 'relative', width: '100%', height: 190 }}>
              <ResponsiveContainer>
                <PieChart>
                  <Pie data={[{ name: 'Occupied', value: occupancy.occupied }, { name: 'Vacant', value: occupancy.vacant }]} dataKey="value" innerRadius="62%" outerRadius="88%" startAngle={90} endAngle={-270} stroke="none">
                    <Cell fill={BLUE} />
                    <Cell fill={GREY} />
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
              <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', pointerEvents: 'none' }}>
                <span className="num" style={{ fontSize: 28, fontWeight: 700 }}>{occupancy.percent}%</span>
              </div>
            </div>
            {decided > 0 ? (
              <p className="muted" style={{ fontSize: 14, marginTop: 8 }}>
                Payment claims, {span}: {verification.verified} verified, {verification.pending} waiting, {verification.rejected} rejected.
              </p>
            ) : null}
          </>
        )}
      </Card>
    </div>
    </div>
  );
}
