import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  ArrowRight,
  BadgeCheck,
  Building2,
  Pause,
  Play,
  ScanText,
  ShieldCheck,
} from 'lucide-react';
import { ctaClick } from '../lib/analytics.js';
import { Link } from '../lib/router.jsx';
import { APP_URL } from '../config.js';
import Magnetic from './Magnetic.jsx';
import WhatsAppIcon from './WhatsAppIcon.jsx';

const HEADLINE = 'Enterprise SaaS products and intelligent software built for scale.'.split(' ');

const REEL_SCENES = [
  {
    id: 'occupancy',
    badge: '01 • Live Occupancy',
    words: ['Track every bed,', 'flat & shop', 'in real time.'],
    sub: 'Sri Sai PG • 24 Beds (21 Occupied, 3 Vacant)',
    stat: '94% Filled',
    accent: '#22d3ee',
    icon: Building2,
    chips: ['Room 204 • Bed A', 'Room 204 • Bed B', 'Flat 301 • 2BHK'],
  },
  {
    id: 'whatsapp',
    badge: '02 • WhatsApp First',
    words: ['Send UPI rent', 'reminders on', 'WhatsApp.'],
    sub: 'Tenants pay in 2 taps, zero app download needed',
    stat: '100% Opt-In',
    accent: '#34d399',
    icon: WhatsAppIcon,
    chips: ['Due: ₹8,500', 'UPI QR Attached', 'Auto-Receipt'],
  },
  {
    id: 'ocr',
    badge: '03 • Self-Hosted AI OCR',
    words: ['AI reads the', '12-digit UTR', 'automatically.'],
    sub: 'PaddleOCR extracts UTR 4129 0873 6251 & flags duplicates',
    stat: 'UTR Verified',
    accent: '#f37021',
    icon: ScanText,
    chips: ['UTR: 4129 0873 6251', 'Amount: ₹8,500', 'No Duplicate'],
  },
  {
    id: 'approve',
    badge: '04 • Direct-to-Bank',
    words: ['Approve in 1 tap', 'with ₹0 gateway', 'commission.'],
    sub: 'Rent settles straight to your bank account via UPI',
    stat: '₹0 Gateway Fee',
    accent: '#a5b4fc',
    icon: BadgeCheck,
    chips: ['Bank Credit OK', 'PDF Receipt Sent', 'Audit Logged'],
  },
];

function TenantMotionReel() {
  const reduce = useReducedMotion();
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(true);

  useEffect(() => {
    if (reduce || !playing) return undefined;
    const id = window.setInterval(() => {
      setIdx((prev) => (prev + 1) % REEL_SCENES.length);
    }, 3200);
    return () => window.clearInterval(id);
  }, [playing, reduce]);

  const scene = REEL_SCENES[idx];
  const Icon = scene.icon;

  return (
    <motion.div
      className="reel-player tilt-card"
      initial={reduce ? false : { opacity: 0, y: 24 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.65, delay: 0.3 }}
      aria-label="Animated Tenant OS product reel"
    >
      <div className="reel-chrome">
        <div className="reel-bars" role="tablist" aria-label="Product reel scenes">
          {REEL_SCENES.map((s, i) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={i === idx}
              aria-label={`Scene ${i + 1}: ${s.badge}`}
              className={`reel-bar${i === idx ? ' on' : i < idx ? ' done' : ''}`}
              onClick={() => setIdx(i)}
            >
              {i === idx && playing && !reduce ? (
                <motion.span
                  key={`prog-${idx}`}
                  className="reel-bar-fill"
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: 1 }}
                  transition={{ duration: 3.2, ease: 'linear' }}
                />
              ) : null}
            </button>
          ))}
        </div>
        <div className="reel-controls">
          <span className="reel-live">
            <span className="reel-dot" aria-hidden="true" />
            TENANT OS REEL
          </span>
          <button
            type="button"
            className="reel-play-btn"
            aria-label={playing ? 'Pause reel' : 'Play reel'}
            onClick={() => setPlaying((p) => !p)}
          >
            {playing ? <Pause size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
          </button>
        </div>
      </div>

      <div className="reel-stage">
        <AnimatePresence mode="wait">
          <motion.div
            key={scene.id}
            className="reel-scene"
            initial={reduce ? false : { opacity: 0, y: 14, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? undefined : { opacity: 0, y: -10, scale: 0.98 }}
            transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="reel-scene-top">
              <span className="reel-badge" style={{ borderColor: scene.accent, color: scene.accent }}>
                <Icon size={14} aria-hidden="true" /> {scene.badge}
              </span>
              <span className="reel-stat">{scene.stat}</span>
            </div>

            <div className="reel-words" aria-live="polite">
              {scene.words.map((line, lineIdx) => (
                <motion.div
                  key={line}
                  className="reel-word-line"
                  initial={reduce ? false : { opacity: 0, x: -16 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.35, delay: 0.08 * lineIdx, ease: [0.22, 1, 0.36, 1] }}
                >
                  {line}
                </motion.div>
              ))}
            </div>

            <p className="reel-sub">{scene.sub}</p>

            <div className="reel-chips">
              {scene.chips.map((c, ci) => (
                <motion.span
                  key={c}
                  className="reel-chip"
                  initial={reduce ? false : { opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.25, delay: 0.22 + ci * 0.07 }}
                >
                  {c}
                </motion.span>
              ))}
            </div>
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="reel-foot">
        <span>SaaS Products</span>
        <span>•</span>
        <span>Custom Web/Mobile</span>
        <span>•</span>
        <span>AI OCR</span>
        <span>•</span>
        <span>WhatsApp API</span>
      </div>
    </motion.div>
  );
}

export default function Hero({ onDemo }) {
  return (
    <section className="hero" id="top" aria-labelledby="hero-h">
      <div
        className="ambient-orb"
        style={{ width: '420px', height: '420px', background: 'rgba(79, 70, 229, 0.32)', top: '-120px', right: '-100px' }}
        aria-hidden="true"
      />
      <div
        className="ambient-orb"
        style={{ width: '300px', height: '300px', background: 'rgba(34, 211, 238, 0.16)', bottom: '-80px', left: '-60px', animationDelay: '-7s' }}
        aria-hidden="true"
      />
      <div
        className="ambient-orb"
        style={{ width: '220px', height: '220px', background: 'rgba(243, 112, 33, 0.14)', top: '42%', left: '32%', animationDelay: '-13s' }}
        aria-hidden="true"
      />
      <div className="grid-bg" aria-hidden="true" />
      <div className="wrap hero-in">
        <div className="hero-copy">
          <div className="hero-badges">
            <span className="glass-badge">
              <ShieldCheck size={14} aria-hidden="true" /> MSME / Udyam Verified
            </span>
            <span className="glass-badge">Cloud-Native SaaS</span>
            <span className="glass-badge">AI OCR</span>
          </div>
          <h1 id="hero-h" aria-label={HEADLINE.join(' ')}>
            {HEADLINE.map((w, i) => (
              <span key={`${w}-${i}`} aria-hidden="true">
                <span className="word-mask">
                  <motion.span
                    className={`word${w === 'SaaS' || w === 'scale.' ? ' gradient-text' : ''}`}
                    initial={{ y: '110%', opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    transition={{ duration: 0.5, delay: 0.05 * i, ease: [0.22, 1, 0.36, 1] }}
                  >
                    {w}
                  </motion.span>
                </span>{' '}
              </span>
            ))}
          </h1>
          <motion.p
            className="lede"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.7 }}
          >
            CrawlUP Tenant OS is a zero commission, WhatsApp first operating system for PGs, apartments and commercial properties.
          </motion.p>
          <div className="hero-cta">
            <Magnetic
              as={Link}
              className="btn primary lg glow"
              to={`${APP_URL}/`}
              onClick={() => ctaClick('explore_tenant_os', 'hero', `${APP_URL}/`)}
            >
              Explore Tenant OS <ArrowRight size={18} aria-hidden="true" />
            </Magnetic>
            <Magnetic
              as="button"
              type="button"
              className="btn ghost-dark lg"
              onClick={() => { ctaClick('book_custom_project', 'hero', 'drawer'); onDemo('custom'); }}
            >
              Book Custom Project
            </Magnetic>
          </div>
        </div>
        <TenantMotionReel />
      </div>
    </section>
  );
}
