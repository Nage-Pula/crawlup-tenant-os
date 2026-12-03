import { useState } from 'react';
import { BadgeCheck, Mail, MapPin, Phone } from 'lucide-react';
import { APP_URL, TENANT_LOGIN_URL, CORP, EMAIL, LEGAL_LINKS } from '../config.js';
import { ctaClick, phoneCallClick } from '../lib/analytics.js';
import { Link, useRoute } from '../lib/router.jsx';
import CrawlupLogo from './CrawlupLogo.jsx';

export default function Footer({ onDemo }) {
  const showLogin = useRoute().path === '/tenant-os';
  const [office, setOffice] = useState('registered');
  const activeOffice = office === 'operational' ? CORP.hyderabad : CORP.guntur;

  return (
    <footer className="footer">
      <div className="wrap foot-grid" data-scroll-x data-fade-end>
        <nav aria-label="Products and solutions">
          <p className="foot-h">Products and solutions</p>
          <Link to="/tenant-os">Tenant OS</Link>
          <Link to="/tenant-os#pg">PG and hostel</Link>
          <Link to="/tenant-os#apartments">Apartments</Link>
          <Link to="/tenant-os#commercial">Commercial shops</Link>
          <button type="button" className="foot-btn" onClick={() => { ctaClick('custom_software', 'footer', 'drawer'); onDemo('custom'); }}>Custom software</button>
          {showLogin ? <a href={`${APP_URL}/login-host`} onClick={() => ctaClick('host_login', 'footer', `${APP_URL}/login-host`)}>Host Login</a> : null}
          {showLogin ? <a href={TENANT_LOGIN_URL} onClick={() => ctaClick('tenant_login', 'footer', TENANT_LOGIN_URL)}>Tenant Login</a> : null}
        </nav>
        <nav aria-label="Company and portfolio">
          <p className="foot-h">Company and portfolio</p>
          <Link to="/#company">About</Link>
          <Link to="/portfolio">Client portfolio</Link>
          <Link to="/contact">Contact</Link>
          <Link to="/school-os">School OS waitlist</Link>
        </nav>
        <nav aria-label="Legal and compliance">
          <p className="foot-h">Legal and compliance</p>
          {LEGAL_LINKS.map((l) => <Link key={l.to} to={l.to}>{l.label}</Link>)}
        </nav>
        <div>
          <p className="foot-h">Corporate offices and direct support</p>
          <div style={{ marginBottom: '6px' }}>
            <CrawlupLogo variant="full" height={24} />
          </div>
          <p>{CORP.kind}.</p>
          <p className="udyam"><BadgeCheck size={15} aria-hidden="true" /> Udyam registered MSME: <strong>{CORP.udyam}</strong></p>
          <p>AP Labour establishment LIN: {CORP.lin}</p>

          <div className="foot-inline">
            <a href={`tel:${CORP.phoneSupport.tel}`} onClick={() => phoneCallClick('footer')}>
              <Phone size={14} aria-hidden="true" />
              <span>{CORP.phoneSupport.label}</span>
            </a>
            <a href={`mailto:${EMAIL}`}>
              <Mail size={14} aria-hidden="true" />
              <span>{EMAIL}</span>
            </a>
          </div>

          <div className="foot-addr-tabs" role="tablist" aria-label="Office addresses">
            <button
              type="button"
              role="tab"
              aria-selected={office === 'registered'}
              className={`foot-addr-btn${office === 'registered' ? ' on' : ''}`}
              onClick={() => setOffice('registered')}
            >
              <MapPin size={13} aria-hidden="true" /> Registered
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={office === 'operational'}
              className={`foot-addr-btn${office === 'operational' ? ' on' : ''}`}
              onClick={() => setOffice('operational')}
            >
              <MapPin size={13} aria-hidden="true" /> Operational
            </button>
          </div>
          <address className="foot-addr" role="tabpanel">
            <strong>{activeOffice.title}</strong>
            {activeOffice.lines.join(' ')}
          </address>
        </div>
      </div>
      <p className="wrap copy">Copyright 2026 {CORP.name}. All rights reserved.</p>
    </footer>
  );
}
