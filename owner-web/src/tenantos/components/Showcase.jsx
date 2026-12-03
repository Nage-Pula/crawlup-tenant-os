import { useEffect, useId, useRef, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from 'framer-motion';
import { AlertTriangle, BadgeCheck, Building2, FileText, History, QrCode, RotateCcw, ScanLine } from 'lucide-react';
import useReveal from '../lib/useReveal.js';
import WhatsAppIcon from './WhatsAppIcon.jsx';

// Every preview here is a SIMULATION with sample data. No tab, button or slider calls the API.

const TABS = [
  { key: 'multi', label: 'Multi property', icon: Building2 },
  { key: 'upi', label: 'Zero gateway UPI', icon: ScanLine },
  { key: 'wa', label: 'WhatsApp first', icon: WhatsAppIcon },
  { key: 'ledger', label: 'Proration and audit', icon: History },
];

const SCOPES = {
  all: { label: 'All properties', hint: 'One view across every property in the account.', rows: [['Sunrise PG', '24 beds, 21 occupied'], ['Lakeview Apartments', '12 flats, 11 let'], ['Metro Plaza', '8 shops, 7 let'], ['Skyline Hub', 'Flats, shops and desks']] },
  pg: { label: 'PG, bed level', hint: 'Property, room, then bed. Sharing type sets the rent.', rows: [['Room 101, Bed A', 'Single, Rs 11,000, occupied'], ['Room 204, Bed A', 'Double sharing, Rs 8,500, occupied'], ['Room 204, Bed B', 'Double sharing, Rs 8,500, vacant'], ['Room 305, Bed C', 'Triple sharing, Rs 7,000, occupied']] },
  apartment: { label: 'Apartment, flat and BHK', hint: 'Block, then flat. The BHK type and the family on the lease.', rows: [['Flat 101', '2BHK, Rs 18,000, let'], ['Flat 102', '3BHK, Rs 26,000, vacant'], ['Flat 201', '2BHK, Rs 18,500, let'], ['Flat 301', '1BHK, Rs 12,000, let']] },
  commercial: { label: 'Commercial, GST', hint: 'Shops and offices, fixed or per sq ft rent, with GST added.', rows: [['Shop 1', 'Rs 42,000 plus GST, let'], ['Shop 4', '620 sq ft, per sq ft rent, let'], ['Office 2A', 'Rs 65,000 plus GST, vacant'], ['Kiosk K1', 'Rs 15,000 plus GST, let']] },
  mixed: { label: 'Mixed use', hint: 'Different property types under one owner, each with its own rules.', rows: [['Block A', '6 flats, monthly rent'], ['Ground floor', '3 shops, GST applies'], ['Third floor', 'Co-working, 10 desks'], ['Terrace', 'Tower lease, annual rent']] },
};

function MultiPreview() {
  const [sel, setSel] = useState('all');
  const s = SCOPES[sel];
  return (
    <div className="pv">
      <LayoutGroup id="scopes">
        <div className="chip-row" role="group" aria-label="Property view">
          {Object.entries(SCOPES).map(([k, v]) => (
            <button key={k} type="button" aria-pressed={sel === k} className={`chip-b${sel === k ? ' on' : ''}`} onClick={() => setSel(k)}>
              {sel === k ? <motion.span layoutId="scope-pill" className="chip-pill" transition={{ type: 'spring', stiffness: 420, damping: 34 }} /> : null}
              <span className="seg-label">{v.label}</span>
            </button>
          ))}
        </div>
      </LayoutGroup>
      <p className="pv-hint" role="status">{s.hint}</p>
      <AnimatePresence mode="wait" initial={false}>
        <motion.ul key={sel} className="rows" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }}>
          {s.rows.map(([a, b]) => <li key={a}><strong>{a}</strong><span>{b}</span></li>)}
        </motion.ul>
      </AnimatePresence>
    </div>
  );
}

function UpiPreview() {
  const reduce = useReducedMotion();
  const [phase, setPhase] = useState(reduce ? 2 : 0); // 0 screenshot, 1 scanning, 2 fields filled
  const [dup, setDup] = useState(false);
  const [approved, setApproved] = useState(false);
  const timers = useRef([]);
  const clear = () => { timers.current.forEach((t) => window.clearTimeout(t)); timers.current = []; };
  const play = () => {
    clear(); setDup(false); setApproved(false);
    if (reduce) { setPhase(2); return; }
    setPhase(0);
    timers.current = [window.setTimeout(() => setPhase(1), 500), window.setTimeout(() => setPhase(2), 1900)];
  };
  useEffect(() => { play(); return clear; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="pv pv-two">
      <div className="shot" aria-label="A sample UPI payment screenshot being scanned">
        <p className="shot-top"><BadgeCheck size={14} aria-hidden="true" /> Payment successful</p>
        <p className="shot-amt">Rs 8,500</p>
        <p className="shot-line">To: Sunrise PG</p>
        <p className="shot-line">UPI Ref No: 412908736251</p>
        <p className="shot-line">3 Dec 2026, 6:42 pm</p>
        {phase === 1 ? <motion.span className="scan" initial={{ top: 0 }} animate={{ top: '100%' }} transition={{ duration: 1.3, ease: 'linear' }} aria-hidden="true" /> : null}
      </div>
      <div className="fields">
        <p className="pv-hint" role="status">{phase < 2 ? (phase === 0 ? 'Screenshot received from the tenant.' : 'Reading the screenshot with self hosted OCR.') : 'Read from the screenshot. Check them against your bank credit.'}</p>
        <dl className="kv">
          <div><dt>UTR</dt><dd className={phase === 2 ? 'filled' : ''}>{phase === 2 ? '412908736251' : '............'}</dd></div>
          <div><dt>Amount</dt><dd className={phase === 2 ? 'filled' : ''}>{phase === 2 ? 'Rs 8,500' : '......'}</dd></div>
          <div><dt>Unit</dt><dd className={phase === 2 ? 'filled' : ''}>{phase === 2 ? 'Room 204, Bed A' : '......'}</dd></div>
        </dl>
        {dup ? <p className="warn" role="alert"><AlertTriangle size={16} aria-hidden="true" /> This UTR was already used on 3 Nov for another payment. Approval is blocked until you review it.</p> : null}
        {approved ? <p className="okay" role="status"><BadgeCheck size={16} aria-hidden="true" /> Approved. Rs 8,500 recorded, gateway fee Rs 0.</p> : null}
        <div className="pv-actions">
          <button type="button" className="btn primary" disabled={phase < 2 || dup || approved} onClick={() => setApproved(true)}>Approve in one click</button>
          <button type="button" className="btn ghost-light" disabled={phase < 2 || approved} aria-pressed={dup} onClick={() => setDup(!dup)}>{dup ? 'Clear the duplicate' : 'Try a duplicate UTR'}</button>
          <button type="button" className="btn link-dark" onClick={play}><RotateCcw size={15} aria-hidden="true" /> Replay</button>
        </div>
        <p className="pv-fine">OCR is only an aid. You confirm the credit in your bank before you approve.</p>
      </div>
    </div>
  );
}

const CHAT = [
  { from: 'os', text: 'Hi Asha, rent of Rs 8,500 for December is due on the 5th. Pay to the UPI QR below.', qr: true },
  { from: 'tenant', text: 'Paid. Screenshot attached.' },
  { from: 'os', text: 'Thank you. Your receipt is ready.', file: 'Receipt_Dec_Room204.pdf' },
  { from: 'tenant', text: 'The tap in my room is leaking.' },
  { from: 'os', text: 'Logged as a maintenance request. The owner has been told.' },
];

function WaPreview() {
  const reduce = useReducedMotion();
  const [n, setN] = useState(reduce ? CHAT.length : 1);
  const timers = useRef([]);
  const clear = () => { timers.current.forEach((t) => window.clearTimeout(t)); timers.current = []; };
  const play = () => {
    clear();
    if (reduce) { setN(CHAT.length); return; }
    setN(1);
    CHAT.slice(1).forEach((_, i) => timers.current.push(window.setTimeout(() => setN(i + 2), 1000 * (i + 1))));
  };
  useEffect(() => { play(); return clear; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="pv pv-two">
      <div className="chat" role="log" aria-label="A sample WhatsApp conversation">
        <AnimatePresence initial={false}>
          {CHAT.slice(0, n).map((m, i) => (
            <motion.div key={i} className={`bubble ${m.from}`} initial={{ opacity: 0, y: 10, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.2 }}>
              <p>{m.text}</p>
              {m.qr ? <span className="qr" role="img" aria-label="A sample UPI QR code"><QrCode size={56} aria-hidden="true" /></span> : null}
              {m.file ? <span className="file"><FileText size={16} aria-hidden="true" /> {m.file}</span> : null}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
      <div className="fields">
        <ul className="ticks">
          <li>Rent reminders on WhatsApp</li>
          <li>A UPI QR with the exact amount</li>
          <li>A PDF receipt after you approve</li>
          <li>Maintenance requests from tenants</li>
          <li>No tenant app to install</li>
        </ul>
        <div className="pv-actions"><button type="button" className="btn link-dark" onClick={play}><RotateCcw size={15} aria-hidden="true" /> Replay</button></div>
        <p className="pv-fine">Sample conversation. Messages go out through the Meta WhatsApp Cloud API to tenants who agreed to receive them.</p>
      </div>
    </div>
  );
}

const LOG = [
  { kind: 'payments', text: 'Payment of Rs 8,500 approved for Room 204, Bed A', who: 'Owner', when: '3 Dec, 6:51 pm' },
  { kind: 'tenancy', text: 'Tenant moved in to Flat 301 on the 11th', who: 'Manager', when: '11 Nov, 10:02 am' },
  { kind: 'deposit', text: 'Deposit of Rs 24,000 received for Flat 301', who: 'Manager', when: '11 Nov, 10:05 am' },
  { kind: 'payments', text: 'Duplicate UTR flagged and held for review', who: 'System', when: '8 Nov, 4:20 pm' },
  { kind: 'deposit', text: 'Deduction of Rs 2,000 for repairs recorded', who: 'Owner', when: '2 Nov, 12:30 pm' },
];

function LedgerPreview() {
  const [day, setDay] = useState(11);
  const [filter, setFilter] = useState('all');
  const rent = 12000;
  const days = 30;
  const left = days - day + 1;
  const prorated = Math.round((rent * left) / days);
  const deposit = 24000;
  const deduction = 2000;
  const refund = deposit - deduction;
  const escalated = Math.round(rent * 1.05);

  const dynamicLog = [
    {
      kind: 'tenancy',
      text: `Tenant moved in to Flat 301 on day ${day} (${left} billable days in IST)`,
      who: 'Manager',
      when: `Day ${day}, 10:02 am`,
    },
    {
      kind: 'payments',
      text: `Prorated first-month rent calculated: Rs ${prorated.toLocaleString('en-IN')} (${left}/30 days of Rs 12,000)`,
      who: 'System',
      when: `Day ${day}, 10:03 am`,
    },
    {
      kind: 'deposit',
      text: `Deposit of Rs ${deposit.toLocaleString('en-IN')} received • Refundable after Rs ${deduction.toLocaleString('en-IN')} repairs: Rs ${refund.toLocaleString('en-IN')}`,
      who: 'Owner',
      when: `Day ${day}, 10:05 am`,
    },
    {
      kind: 'payments',
      text: `Renewal schedule set: 5% annual escalation takes rent to Rs ${escalated.toLocaleString('en-IN')}/mo`,
      who: 'Owner',
      when: 'Scheduled',
    },
    {
      kind: 'payments',
      text: 'Duplicate UTR flagged and held for review',
      who: 'System',
      when: '8 Nov, 4:20 pm',
    },
  ];

  const shown = dynamicLog.filter((e) => filter === 'all' || e.kind === filter);
  return (
    <div className="pv pv-two">
      <div className="fields">
        <label className="range-l" htmlFor="mv-day">Move in on day <strong>{day}</strong> of a 30 day month (IST)</label>
        <input id="mv-day" type="range" min="1" max="30" value={day} onChange={(e) => setDay(Number(e.target.value))} aria-describedby="mv-out" />
        <p id="mv-out" className="calc-out" role="status">{left} days at Rs 12,000 a month is <strong>Rs {prorated.toLocaleString('en-IN')}</strong> for the first month.</p>
        <p className="pv-fine">Annual escalation, example: a 5 percent rise takes Rs 12,000 to Rs {escalated.toLocaleString('en-IN')} at renewal. The percentage is yours to set.</p>
        <dl className="kv">
          <div><dt>First month prorated</dt><dd className="filled">Rs {prorated.toLocaleString('en-IN')}</dd></div>
          <div><dt>Deposit received</dt><dd className="filled">Rs {deposit.toLocaleString('en-IN')}</dd></div>
          <div><dt>Deductions</dt><dd className="filled">Rs {deduction.toLocaleString('en-IN')}</dd></div>
          <div><dt>To refund</dt><dd className="filled">Rs {refund.toLocaleString('en-IN')}</dd></div>
        </dl>
      </div>
      <div>
        <div className="chip-row" role="group" aria-label="Filter the activity log">
          {[['all', 'All'], ['payments', 'Payments'], ['tenancy', 'Tenancy'], ['deposit', 'Deposit']].map(([k, l]) => (
            <button key={k} type="button" aria-pressed={filter === k} className={`chip-b plain${filter === k ? ' on' : ''}`} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
        <ul className="rows log" aria-label="Sample activity log">
          {shown.map((e) => <li key={e.text}><strong>{e.text}</strong><span>{e.who}, {e.when}</span></li>)}
        </ul>
        <p className="pv-fine">The activity log is append only: entries cannot be edited or deleted.</p>
      </div>
    </div>
  );
}

const PANELS = { multi: MultiPreview, upi: UpiPreview, wa: WaPreview, ledger: LedgerPreview };

export default function Showcase() {
  useReveal();
  const [tab, setTab] = useState('multi');
  const id = useId();
  const refs = useRef({});
  const Panel = PANELS[tab];
  // Arrow keys, Home and End move between tabs, as in any tab list.
  const onKey = (e) => {
    const i = TABS.findIndex((t) => t.key === tab);
    let next = null;
    if (e.key === 'ArrowRight') next = TABS[(i + 1) % TABS.length];
    else if (e.key === 'ArrowLeft') next = TABS[(i - 1 + TABS.length) % TABS.length];
    else if (e.key === 'Home') next = TABS[0];
    else if (e.key === 'End') next = TABS[TABS.length - 1];
    if (next) { e.preventDefault(); setTab(next.key); refs.current[next.key] && refs.current[next.key].focus(); }
  };
  return (
    <section className="section dark-s mesh-bg reveal" id="inside" aria-labelledby="inside-h">
      <div className="wrap">
        <p className="eyebrow">Product tour</p>
        <h2 id="inside-h">Inside CrawlUP Rental OS</h2>
        <p className="sub-d">Four things owners ask about most. Each preview is a simulation with sample data, so you can try it without an account.</p>
        <LayoutGroup id="showcase-tabs">
          <div className="tabs" data-scroll-x data-fade-end role="tablist" aria-label="Rental OS features" onKeyDown={onKey}>
            {TABS.map((t) => {
              const Icon = t.icon;
              return (
                <button key={t.key} ref={(el) => { refs.current[t.key] = el; }} type="button" role="tab" id={`${id}-t-${t.key}`} aria-selected={tab === t.key} aria-controls={`${id}-p`} tabIndex={tab === t.key ? 0 : -1} className={tab === t.key ? 'tab on' : 'tab'} onClick={() => setTab(t.key)}>
                  {tab === t.key ? <motion.span layoutId="tab-pill" className="tab-pill" transition={{ type: 'spring', stiffness: 420, damping: 34 }} /> : null}
                  <span className="tab-in"><Icon size={16} aria-hidden="true" />{t.label}</span>
                </button>
              );
            })}
          </div>
        </LayoutGroup>
        <div className="tab-panel" role="tabpanel" id={`${id}-p`} aria-labelledby={`${id}-t-${tab}`} tabIndex={0}>
          <Panel key={tab} />
        </div>
      </div>
    </section>
  );
}
