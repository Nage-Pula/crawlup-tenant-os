import { useEffect, useRef, useState } from 'react';
import { LayoutGroup, motion, useReducedMotion } from 'framer-motion';
import {
  ArrowRight,
  BadgeCheck,
  Check,
  ScanText,
  Send,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { APP_URL, TENANT_LOGIN_URL, FEATURES, TECH } from './config.js';
import { ctaClick } from './lib/analytics.js';
import { Link } from './lib/router.jsx';
import useReveal from './lib/useReveal.js';
import { Card } from './components/Bento.jsx';
import HorizontalScrollTrack from './components/HorizontalScrollTrack.jsx';
import Showcase from './components/Showcase.jsx';
import Calculator from './components/Calculator.jsx';
import Pricing from './components/Pricing.jsx';
import Faq from './components/Faq.jsx';
import Magnetic from './components/Magnetic.jsx';
import WhatsAppIcon from './components/WhatsAppIcon.jsx';

const SEGMENTS = [
  {
    id: 'pg',
    mode: 'pg',
    accent: 'seg-indigo',
    title: 'PGs and hostels',
    text: 'Bed-level occupancy across single, double, and triple-sharing rooms. Auto-track security deposits per bed, notice periods, EB meter splits, and WhatsApp rent reminders on the 5th.',
    bullets: ['Bed & sharing-type rate cards', 'Per-bed deposit & notice tracking', 'Room-wise electricity meter billing'],
  },
  {
    id: 'apartments',
    mode: 'apartment',
    accent: 'seg-emerald',
    title: 'Residential apartments',
    text: 'Block & BHK-wise flat leases for families and working professionals. IST day-based move-in proration, configurable annual % rent escalation, and instant PDF receipts.',
    bullets: ['1BHK / 2BHK / 3BHK flat directory', 'IST calendar-day move-in proration', 'Custom annual % rent escalation'],
  },
  {
    id: 'commercial',
    mode: 'commercial',
    accent: 'seg-orange',
    title: 'Commercial complexes and shops',
    text: 'Manage retail shops, showrooms, and offices with fixed or per-sq-ft rent, 18% GST calculation, deposit deductions, and immutable payment audit trails.',
    bullets: ['Per-sq-ft or fixed monthly rent', 'GST-ready billing & deposit ledger', 'Direct-to-bank UPI with UTR lock'],
  },
  {
    id: 'mixed',
    mode: 'mixed',
    accent: 'seg-blue',
    title: 'Mixed use and co-working',
    text: 'Run hostels, flats, ground-floor shops, and co-working desks under one owner login. Switch between properties or view consolidated dues, plus role-based staff access.',
    bullets: ['Multi-property consolidated view', 'Separate rules & UPI VPA per building', 'Owner + staff role permissions'],
  },
];

const HASH_TO_MODE = {
  '#pg': 'pg',
  '#apartments': 'apartment',
  '#commercial': 'commercial',
  '#mixed': 'mixed',
};

const HERO_MODES = {
  pg: { label: 'PG / Hostel', unit: 'Sri Sai PG • Room 204, Bed B', tenant: 'Rahul K. (Software Engineer)', rent: '8,500', utr: '412908736251', sub: 'Double sharing • Due on 5th • Deposit ₹15,000' },
  apartment: { label: 'Residential Apartment', unit: 'Lakshmi Residency • Flat 301', tenant: 'Suresh Reddy & Family (2BHK)', rent: '18,000', utr: '503317294086', sub: 'Monthly lease • Due on 1st • Maintenance incl.' },
  commercial: { label: 'Commercial Complex / Shops', unit: 'Arundelpet Plaza • Shop 4', tenant: 'Annapurna Medical & Pharma', rent: '42,000', utr: '618240571933', sub: 'Ground floor • Plus 18% GST • Due on 7th' },
  mixed: { label: 'Mixed-Use Building', unit: 'Hitech Hub • Desk 12 & Shop 2', tenant: 'Kiran Studio & Co-Work', rent: '24,500', utr: '729104856312', sub: 'Consolidated multi-unit ledger • 100% direct UPI' },
};

const FLOW_STEPS = [
  { icon: Send, text: 'Send WhatsApp Reminder' },
  { icon: Smartphone, text: 'Tenant Shares UPI Screenshot' },
  { icon: ScanText, text: 'AI OCR Auto-Fills 12-Digit UTR' },
  { icon: BadgeCheck, text: 'Host Approves (₹0 Gateway Fee)' },
];

const groupUtr = (u) => u.replace(/(\d{4})(?=\d)/g, '$1 ');

function HeroSimulator({ mode, setMode }) {
  const [phase, setPhase] = useState(0);
  const timers = useRef([]);
  const reduce = useReducedMotion();
  const clear = () => { timers.current.forEach((t) => window.clearTimeout(t)); timers.current = []; };
  useEffect(() => clear, []);

  const m = HERO_MODES[mode];
  const pick = (k) => { clear(); setMode(k); setPhase(0); };
  const send = () => {
    clear();
    if (reduce) { setPhase(3); return; }
    setPhase(1);
    timers.current = [
      window.setTimeout(() => setPhase(2), 800),
      window.setTimeout(() => setPhase(3), 1700),
    ];
  };
  const reset = () => { clear(); setPhase(0); };
  const label = ['Rent pending', 'Reminder sent', 'Screenshot received', 'UTR read, waiting for you', 'Verified paid'][phase];

  return (
    <div className="demo glass" role="group" aria-label="Interactive simulation of Tenant OS">
      <div className="demo-top">
        <span className="demo-tag">Live Simulator</span>
        <span className="demo-note">Sample data, ₹0 gateway fee</span>
      </div>
      <LayoutGroup id="rental-hero-modes">
        <div className="seg" role="group" aria-label="Property type" style={{ flexWrap: 'wrap', display: 'flex' }}>
          {Object.entries(HERO_MODES).map(([k, v]) => (
            <button
              key={k}
              type="button"
              aria-pressed={mode === k}
              className={mode === k ? 'on' : ''}
              onClick={() => pick(k)}
              style={{ flex: '1 1 auto', padding: '0 10px' }}
            >
              {mode === k ? (
                <motion.span
                  layoutId="rental-hero-pill"
                  className="seg-pill"
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                />
              ) : null}
              <span className="seg-label">{v.label}</span>
            </button>
          ))}
        </div>
      </LayoutGroup>
      <motion.div
        key={mode}
        className="ledger"
        initial={reduce ? false : { opacity: 0.7, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22 }}
      >
        <div className="ledger-row">
          <div>
            <p className="ledger-unit">{m.unit}</p>
            <p className="ledger-tenant">{m.tenant}</p>
            <p className="ledger-sub">{m.sub}</p>
          </div>
          <div className="ledger-amt">
            <span className="rupee">₹{m.rent}</span>
            <span className={`badge-s ${phase === 4 ? 'paid' : phase === 0 ? 'pending' : 'sent'}`}>
              {phase === 4 ? <BadgeCheck size={14} aria-hidden="true" /> : null}
              {label}
            </span>
          </div>
        </div>
        <ol className="steps" aria-label="The four step flow">
          {FLOW_STEPS.map((s, i) => {
            const state = phase > i ? 'done' : phase === i ? 'now' : 'todo';
            const Icon = s.icon;
            return (
              <li key={s.text} className={`step ${state}`} aria-current={state === 'now' ? 'step' : undefined}>
                <span className="step-dot" aria-hidden="true">
                  {state === 'done' ? <Check size={14} /> : <Icon size={14} />}
                </span>
                <span>{s.text}</span>
              </li>
            );
          })}
        </ol>
        {phase >= 3 ? (
          <p className="utr">
            UTR <strong>{groupUtr(m.utr)}</strong> <span>12 digits, ₹{m.rent}</span>
          </p>
        ) : null}
        <div className="ledger-actions">
          {phase === 0 ? (
            <button type="button" className="btn wa" onClick={send}>
              <WhatsAppIcon size={16} /> Send WhatsApp Reminder
            </button>
          ) : null}
          {phase >= 1 && phase < 3 ? (
            <button type="button" className="btn wa" disabled>
              Processing OCR…
            </button>
          ) : null}
          {phase === 3 ? (
            <button type="button" className="btn primary glow" onClick={() => setPhase(4)}>
              <BadgeCheck size={16} aria-hidden="true" /> Host Approves (₹0 Fee)
            </button>
          ) : null}
          {phase === 4 ? (
            <button type="button" className="btn link-dark" onClick={reset}>
              Reset simulation
            </button>
          ) : null}
        </div>
        <p className="demo-fine">You verify the bank credit before approving. AI OCR only extracts the screenshot UTR.</p>
      </motion.div>
    </div>
  );
}

export default function RentalOsPage({ onDemo }) {
  useReveal();
  const [propertyType, setPropertyType] = useState(() => HASH_TO_MODE[window.location.hash] || 'pg');

  useEffect(() => {
    const onHash = () => {
      const m = HASH_TO_MODE[window.location.hash];
      if (m) setPropertyType(m);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // A link from the company site such as /#pricing or /#pg: the page renders after the browser looked for the anchor, so scroll once.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!id) return undefined;
    const t = window.setTimeout(() => { const el = document.getElementById(id); if (el) el.scrollIntoView(); }, 120);
    return () => window.clearTimeout(t);
  }, []);

  return (
    <>
      <section className="hero page-hero" aria-labelledby="ros-h">
        <div
          className="ambient-orb"
          style={{ width: '380px', height: '380px', background: 'rgba(34, 211, 238, 0.22)', top: '-90px', right: '-80px' }}
          aria-hidden="true"
        />
        <div
          className="ambient-orb"
          style={{ width: '260px', height: '260px', background: 'rgba(243, 112, 33, 0.18)', bottom: '-60px', left: '-40px', animationDelay: '-9s' }}
          aria-hidden="true"
        />
        <div className="wrap hero-in">
          <div className="hero-copy">
            <p className="eyebrow">Flagship Product • Zero-Gateway Tenant OS</p>
            <h1 id="ros-h">CrawlUP Tenant OS: rent operations for PGs, apartments &amp; shops</h1>
            <p className="lede">
              A zero commission, WhatsApp first operating system. Rent goes straight to your UPI, tenants need no app, and you stay in control of every approval.
            </p>
            <div style={{ marginTop: '20px' }}>
              <p style={{ fontSize: '13px', color: '#a5b4fc', fontWeight: 600, marginBottom: '8px' }}>
                I manage a:
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {Object.entries(HERO_MODES).map(([key, val]) => (
                  <button
                    key={key}
                    type="button"
                    className="glass-badge"
                    onClick={() => setPropertyType(key)}
                    style={{
                      cursor: 'pointer',
                      background: propertyType === key ? 'rgba(243, 112, 33, 0.85)' : 'rgba(255, 255, 255, 0.12)',
                      borderColor: propertyType === key ? '#ffb46e' : 'rgba(255, 255, 255, 0.22)',
                    }}
                  >
                    {val.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="hero-cta">
              <Magnetic
                as="a"
                className="btn primary lg glow"
                href={`${APP_URL}/login-host`}
                onClick={() => ctaClick('host_login', 'tenant_os_page', `${APP_URL}/login-host`)}
              >
                Host Login <ArrowRight size={18} aria-hidden="true" />
              </Magnetic>
              <Magnetic
                as="a"
                className="btn ghost-dark lg"
                href={TENANT_LOGIN_URL}
                onClick={() => ctaClick('tenant_login', 'tenant_os_page', TENANT_LOGIN_URL)}
              >
                Tenant Login
              </Magnetic>
              <Magnetic
                as="button"
                type="button"
                className="btn ghost-dark lg"
                onClick={() => { ctaClick('book_live_demo', 'tenant_os_page', 'drawer'); onDemo('rental_saas'); }}
              >
                Book Live Demo
              </Magnetic>
            </div>
          </div>
          <HeroSimulator mode={propertyType} setMode={setPropertyType} />
        </div>
      </section>

      <section className="section" aria-labelledby="seg-h">
        <div className="wrap">
          <h2 id="seg-h">Built for every kind of property</h2>
          <HorizontalScrollTrack className="segments-hscroll" ariaLabel="Property segments">
            {SEGMENTS.map((s, i) => (
              <article
                key={s.id}
                id={s.id}
                className={`seg-card ${s.accent}${propertyType === s.mode ? ' active-seg' : ''} reveal`}
                data-reveal-delay={i * 70}
              >
                <h3>{s.title}</h3>
                <p>{s.text}</p>
                <ul className="seg-bullets">
                  {s.bullets.map((b) => (
                    <li key={b}><Check size={14} aria-hidden="true" /> {b}</li>
                  ))}
                </ul>
              </article>
            ))}
          </HorizontalScrollTrack>
        </div>
      </section>

      <section className="section light mesh-bg" aria-labelledby="feat-h">
        <div className="wrap">
          <h2 id="feat-h">What is inside</h2>
          <HorizontalScrollTrack
            className="bento-hscroll"
            ariaLabel="What is inside Tenant OS and Engineered for trust"
            secondaryLabel="Engineered for trust"
            secondaryChildren={TECH.map((f) => <Card key={f.key} f={f} />)}
          >
            {FEATURES.map((f) => <Card key={f.key} f={f} />)}
          </HorizontalScrollTrack>
        </div>
      </section>

      <Showcase />
      <Calculator />
      <Pricing onDemo={onDemo} />

      <section className="section light mesh-bg" aria-labelledby="trust-h">
        <div className="wrap">
          <div className="trust-banner glass-light reveal">
            <div className="trust-head">
              <span className="trust-ico" aria-hidden="true">
                <ShieldCheck size={24} />
              </span>
              <div>
                <p className="eyebrow dark" style={{ marginBottom: '2px' }}>Security &amp; Compliance</p>
                <h2 id="trust-h" style={{ fontSize: '24px' }}>Privacy &amp; Data Security</h2>
              </div>
            </div>
            <div className="trust-grid">
              <div className="trust-item">
                <strong>DPDP Act 2023 Compliant</strong>
                Purpose-limited tenant records with consent and grievance handling.
              </div>
              <div className="trust-item">
                <strong>Aadhaar / ID Last-4 Masking</strong>
                Sensitive KYC numbers are masked at display and stored with strict access control.
              </div>
              <div className="trust-item">
                <strong>Zero-Gateway Direct-to-Bank</strong>
                Rent settles directly to your own UPI ID, and CrawlUP never touches or holds tenant funds.
              </div>
            </div>
            <div className="trust-links">
              <Link to="/privacy-policy">Privacy Policy</Link>
              <Link to="/terms">Terms of Service</Link>
              <Link to="/security">Security Architecture</Link>
            </div>
          </div>
        </div>
      </section>

      <Faq />
    </>
  );
}
