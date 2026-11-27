import { useRef } from 'react';
import { useReducedMotion } from 'framer-motion';
import { Cloud, FileScan, History, KeyRound, LayoutGrid, QrCode, ScanText, ShieldCheck, Smartphone, Zap } from 'lucide-react';
import { FEATURES, TECH } from '../config.js';
import useReveal from '../lib/useReveal.js';
import HorizontalScrollTrack from './HorizontalScrollTrack.jsx';
import WhatsAppIcon from './WhatsAppIcon.jsx';

const ICONS = {
  multi: LayoutGrid,
  upi: QrCode,
  ocr: FileScan,
  wa: WhatsAppIcon,
  audit: History,
  utilities: Zap,
  aws: Cloud,
  idor: KeyRound,
  paddle: ScanText,
  meta: WhatsAppIcon,
  pwa: Smartphone,
  rbac: ShieldCheck,
};

const ACCENTS = {
  multi: 'accent-indigo',
  upi: 'accent-emerald',
  ocr: 'accent-orange',
  wa: 'accent-blue',
  audit: 'accent-cyan',
  utilities: 'accent-indigo',
  aws: 'accent-indigo',
  idor: 'accent-blue',
  paddle: 'accent-orange',
  meta: 'accent-emerald',
  pwa: 'accent-cyan',
  rbac: 'accent-blue',
};

// Each card has a radial spotlight that follows the mouse (two CSS variables). Uniform card sizing across all breakpoints.
export function Card({ f }) {
  const ref = useRef(null);
  const reduce = useReducedMotion();
  const Icon = ICONS[f.key] || LayoutGrid;
  const accent = ACCENTS[f.key] || 'accent-indigo';
  function move(e) {
    if (reduce || e.pointerType !== 'mouse' || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    ref.current.style.setProperty('--mx', `${e.clientX - r.left}px`);
    ref.current.style.setProperty('--my', `${e.clientY - r.top}px`);
  }
  return (
    <article
      ref={ref}
      className={`bento-card glass-card ${accent}`}
      onPointerMove={move}
    >
      <span className="bento-ico" aria-hidden="true"><Icon size={20} /></span>
      <h3>{f.title}{f.badge ? <span className="soon">{f.badge}</span> : null}</h3>
      <p>{f.text}</p>
    </article>
  );
}

export default function Bento() {
  useReveal();
  return (
    <section className="section light mesh-bg" id="tenant-os" aria-labelledby="tenant-os-h">
      <div className="wrap">
        <p className="eyebrow dark">What CrawlUP Builds</p>
        <h2 id="tenant-os-h">Tenant OS, built for how rent really works in India</h2>
        <p className="sub">One place for PGs, hostels, apartments and commercial rentals: tenants, rent, deposits, bills and receipts.</p>
        <HorizontalScrollTrack
          className="bento-hscroll"
          ariaLabel="Tenant OS features and engineering"
          secondaryLabel="Engineered for trust"
          secondaryChildren={TECH.map((f) => <Card key={f.key} f={f} />)}
        >
          {FEATURES.map((f) => <Card key={f.key} f={f} />)}
        </HorizontalScrollTrack>
      </div>
    </section>
  );
}
