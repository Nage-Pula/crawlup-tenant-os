import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { getOcrStatus } from '../api/ocr.js';
import { ARRIVALS } from '../lib/utilities.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Icon from '../components/Icon.jsx';
import SecurityIntegrations from '../components/SecurityIntegrations.jsx';
import WhatsAppBotCard from '../components/WhatsAppBotCard.jsx';

const ITEMS = [
  { icon: 'camera', name: 'Upload photo or PDF', arrival: 'upload', text: 'You attach the bill and type the amount.' },
  { icon: 'message', name: 'Forward email', arrival: 'email', text: 'Forward the board email and the bill is read for you.' },
  { icon: 'wallet', name: 'Auto fetch (BBPS)', arrival: 'bbps', text: 'The bill is fetched from the board with the consumer number.' },
];

// Where each way of getting a bill stands. Owner only. Nothing here takes a payment: paying the board is a link to its own site.
export default function Integrations() {
  // On when the self hosted OCR service answers its health check. Off or unreachable just means typing the amount, as before.
  const ocr = useQuery({ queryKey: ['ocr-status'], queryFn: getOcrStatus, staleTime: 15000, retry: false });
  const ocrOn = Boolean(ocr.data && ocr.data.ocr_available);
  return (
    <AppShell>
      <PageHeader eyebrow="Owner only" title="Integrations" />
      <div className="stack integrations">
        <p className="inline-note" role="note">These are the ways a utility bill can reach you. You pick one for each bill in Property settings, Utilities. This app never takes the payment: paying the board opens its own site.</p>
        <Card title="Typing a bill in">
          <div className="int-row">
            <span className="util-ico" aria-hidden="true"><Icon name="edit" size={22} /></span>
            <div className="rc-row-text"><strong>Type it in</strong><span className="muted">Always works. You type the amount from the bill.</span></div>
            <span className="occ-chip occupied">Ready</span>
          </div>
        </Card>
        <Card title="Other ways">
          <ul className="int-list">
            {ITEMS.map((i) => {
              const base = ARRIVALS.find((a) => a.key === i.arrival).status;
              const status = i.arrival === 'upload' && ocrOn ? { state: 'ready', text: 'On. Bills you upload are read for you: you check the amount and fix anything wrong.' } : base;
              return (
                <li key={i.arrival} className="int-row">
                  <span className="util-ico" aria-hidden="true"><Icon name={i.icon} size={22} /></span>
                  <div className="rc-row-text"><strong>{i.name}</strong><span className="muted">{i.text}</span><span className="muted">{status.text}</span></div>
                  <span className={`occ-chip ${status.state === 'ready' ? 'occupied' : 'vacant'}`}>{i.arrival === 'upload' && ocrOn ? 'On' : status.state === 'ready' ? 'Ready' : 'Needs setup'}</span>
                </li>
              );
            })}
          </ul>
        </Card>
        <Link className="btn ghost" to="/properties/settings?tab=utilities">Open Utilities settings</Link>
        <h2 className="section-title" style={{ fontSize: 18, margin: '8px 0 0' }}>Tenant onboarding</h2>
        <Card title="Onboarding forms">
          <div className="int-row">
            <span className="util-ico" aria-hidden="true"><Icon name="tenants" size={22} /></span>
            <div className="rc-row-text"><strong>Let new tenants fill their own details</strong><span className="muted">Choose the fields, share one link on WhatsApp or as a QR. They appear in Tenants at once.</span></div>
          </div>
          <Link className="btn" to="/onboarding-forms">Open onboarding forms</Link>
        </Card>
        <h2 className="section-title" style={{ fontSize: 18, margin: '8px 0 0' }}>WhatsApp</h2>
        <WhatsAppBotCard />
        <Card title="WhatsApp hub">
          <div className="int-row">
            <span className="util-ico" aria-hidden="true"><Icon name="message" size={22} /></span>
            <div className="rc-row-text"><strong>Templates, targeted messages and your own bot menu</strong><span className="muted">Message all tenants, one property, exact rooms or only those who owe rent. Add WiFi, food timings and house rules to the bot.</span></div>
          </div>
          <Link className="btn" to="/whatsapp">Open WhatsApp</Link>
        </Card>
        <h2 className="section-title" style={{ fontSize: 18, margin: '8px 0 0' }}>Sign in and security</h2>
        <SecurityIntegrations />
      </div>
    </AppShell>
  );
}
