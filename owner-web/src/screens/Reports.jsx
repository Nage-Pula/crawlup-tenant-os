import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../state/AuthContext.jsx';
import { mockRentMonth } from '../mock/rent.js';
import { mockReports } from '../mock/reports.js';
import { formatPaise } from '../lib/money.js';
import { useMediaQuery } from '../lib/useMediaQuery.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Chip from '../components/Chip.jsx';
import Button from '../components/Button.jsx';
import Icon from '../components/Icon.jsx';
import SampleDataTag from '../components/SampleDataTag.jsx';
import BarChart from '../charts/BarChart.jsx';
import LineChart from '../charts/LineChart.jsx';
import ChipRow from '../components/ChipRow.jsx';

const RANGES = ['Last 12 months', 'This year', 'Custom range'];

export default function Reports() {
  const [range, setRange] = useState(RANGES[0]);
  const wide = useMediaQuery('(min-width: 768px)');
  const { user } = useAuth();
  const rate = Math.round((mockRentMonth.collected_paise / mockRentMonth.expected_paise) * 100);

  const kpis = [
    { key: 'collected', label: 'Collected this month', value: formatPaise(mockRentMonth.collected_paise), tone: '' },
    { key: 'occupancy', label: 'Average occupancy', value: `${mockReports.average_occupancy_pct}%`, tone: '' },
    { key: 'dues', label: 'Dues pending', value: formatPaise(mockRentMonth.dues_paise), tone: 'warn' },
    { key: 'rate', label: 'Collection rate', value: `${rate}%`, tone: '' },
  ];

  const bars = mockReports.months.map((m, i) => ({
    label: m,
    value: mockReports.collected_paise[i],
    highlight: i === mockReports.months.length - 1,
  }));

  return (
    <AppShell>
      <PageHeader eyebrow="Rent and occupancy over time" title="Reports" actions={<SampleDataTag />} />

      {user && user.role === 'owner' ? (
        <Link to="/reports/statement" className="rep-card stmt-link" data-testid="statement-link">
          <span className="rep-icon" aria-hidden="true"><Icon name="report" size={22} /></span>
          <div className="grow">
            <h3>Monthly Statement &amp; CA Export</h3>
            <p className="muted">Rent collected, dues, expenses, deposits and net income by property. Download the CA PDF or CSV, or send it on WhatsApp.</p>
          </div>
          <Icon name="chevronRight" size={20} />
        </Link>
      ) : null}

      <div className="toolbar">
        <ChipRow role="group" aria-label="Report range">
          {RANGES.map((r) => (
            <Chip key={r} active={range === r} onClick={() => setRange(r)}>{r}</Chip>
          ))}
        </ChipRow>
        <div className="row" style={{ gap: 10 }}>
          <Button variant="ghost" disabled title="Coming soon">All properties</Button>
          <Button disabled title="Coming soon">
            <Icon name="download" size={18} />
            Export all
          </Button>
        </div>
      </div>

      <div className="rep-kpis">
        {kpis.map((k) => (
          <div key={k.key} className={`kpi${k.tone ? ` ${k.tone}` : ''}`}>
            <span className="label">{k.label}</span>
            <span className="num value">{k.value}</span>
          </div>
        ))}
      </div>

      <div className="rep-charts">
        <Card title="Rent collected, last 12 months" action={<span className="aside">in lakh ₹</span>}>
          <BarChart
            label="Rent collected by month"
            fluid={wide}
            height={wide ? 230 : 150}
            maxBarWidth={wide ? 34 : 16}
            items={bars}
            formatValue={formatPaise}
            formatTop={(v) => (v / 10000000).toFixed(1)}
          />
        </Card>
        <Card title="Occupancy trend" action={<span className="aside">% of beds</span>}>
          <LineChart
            label="Occupancy by month"
            fluid={wide}
            height={wide ? 230 : 170}
            values={mockReports.occupancy_pct}
            labels={mockReports.months}
            suffix="%"
          />
        </Card>
      </div>

      <section aria-label="Downloadable reports">
        <div className="rep-cards">
          {mockReports.cards.map((c) => (
            <div className="rep-card" key={c.key}>
              <span className="rep-icon" aria-hidden="true"><Icon name={c.icon} size={22} /></span>
              <div className="grow">
                <h3>{c.title}</h3>
                <p className="muted">{c.text}</p>
              </div>
              <button type="button" className="icon-btn" disabled aria-label={`Download ${c.title} report, coming soon`} title="Coming soon">
                <Icon name="download" size={20} />
              </button>
            </div>
          ))}
        </div>
      </section>
    </AppShell>
  );
}
