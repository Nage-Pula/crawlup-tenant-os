import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../state/AuthContext.jsx';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Icon from '../components/Icon.jsx';
import EmptyState from '../components/EmptyState.jsx';
import Button from '../components/Button.jsx';

// The import area: three separate imports, each with its own template, preview and result. Pick by what your file holds.
const ITEMS = [
  { to: '/import/properties', title: 'Properties', text: 'A file of properties: name, type, address, unit label, GST and yearly increase. One row is one property.', first: 'Start here to set up several buildings.' },
  { to: '/import/rooms', title: 'Rooms', text: 'A file of floors, rooms or units and their beds, added to one property you choose. A triple room makes 3 beds.', first: 'Pick the property, then upload.' },
  { to: '/tenants/import', title: 'Tenants', text: 'A file of people, with or without their room and tenancy: names, phones, start dates, deposits and opening dues.', first: 'Needs the rooms to exist, or sets them up too.' },
];

export default function ImportHub() {
  const { user } = useAuth();
  const navigate = useNavigate();
  if (!user || user.role !== 'owner') {
    return <AppShell nav={false}><EmptyState icon="lock" title="Owner only" text="Only the owner of the account can import." action={<Button onClick={() => navigate('/')}>Back</Button>} /></AppShell>;
  }
  return (
    <AppShell>
      <PageHeader title="Import from a file" eyebrow="CSV or Excel" onBack={() => navigate(-1)} />
      <div className="imp-hub">
        {ITEMS.map((it) => (
          <Link key={it.to} to={it.to} className="imp-hub-card">
            <Card title={it.title}>
              <div className="stack" style={{ gap: 8 }}>
                <p className="wrap-any">{it.text}</p>
                <span className="muted wrap-any">{it.first}</span>
                <span className="row" style={{ gap: 6 }}><strong>Open</strong><Icon name="chevronRight" size={16} /></span>
              </div>
            </Card>
          </Link>
        ))}
      </div>
    </AppShell>
  );
}
