import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown, Copy, Mail, Menu, Phone, X } from 'lucide-react';
import { APP_URL, CORP, EMAIL, WA_LINK } from '../config.js';
import { ctaClick, phoneCallClick, whatsappContactClick } from '../lib/analytics.js';
import { Link, SITE_URL, useRoute } from '../lib/router.jsx';
import { NAV } from '../config.js';
import CrawlupLogo, { CrawlupMark } from './CrawlupLogo.jsx';
import Magnetic from './Magnetic.jsx';
import WhatsAppIcon from './WhatsAppIcon.jsx';

// A slim interactive contact bar over a frosted glass mega nav.
export default function Nav({ onDemo }) {
  const [open, setOpen] = useState(null);
  const [mobile, setMobile] = useState(false);
  const [copied, setCopied] = useState(null);
  const bar = useRef(null);
  const showLogin = useRoute().path === '/tenant-os';

  const copyText = (e, val, key) => {
    e.preventDefault();
    e.stopPropagation();
    if (navigator.clipboard) navigator.clipboard.writeText(val).catch(() => {});
    setCopied(key);
    window.setTimeout(() => setCopied((prev) => (prev === key ? null : prev)), 1600);
  };

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') { setOpen(null); setMobile(false); } };
    const onDown = (e) => { if (bar.current && !bar.current.contains(e.target)) setOpen(null); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('pointerdown', onDown); };
  }, []);

  const go = () => { setOpen(null); setMobile(false); };
  const login = () => ctaClick('owner_login', 'header', APP_URL);
  const demo = (where) => { ctaClick('book_live_demo', where, 'drawer'); onDemo(); };
  return (
    <header className="nav glass-nav" ref={bar}>
      <div className="utility">
        <div className="utility-in">
          <div className="u-group">
            <a href={`tel:${CORP.phoneSupport.tel}`} className="u-pill" onClick={() => phoneCallClick('utility_bar')}>
              <span className="u-live-dot" aria-hidden="true" />
              <Phone size={13} aria-hidden="true" />
              <span>{CORP.phoneSupport.label}</span>
            </a>
            <button
              type="button"
              className="u-copy"
              aria-label="Copy support phone number"
              onClick={(e) => copyText(e, CORP.phoneSupport.label, 'phone')}
            >
              {copied === 'phone' ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
            </button>
          </div>
          <div className="u-group">
            <a href={`mailto:${EMAIL}`} className="u-mail u-pill" aria-label={`Email ${EMAIL}`} onClick={() => ctaClick('support_email', 'utility_bar', `mailto:${EMAIL}`)}>
              <Mail size={13} aria-hidden="true" />
              <span>{EMAIL}</span>
            </a>
            <button
              type="button"
              className="u-copy"
              aria-label="Copy support email"
              onClick={(e) => copyText(e, EMAIL, 'email')}
            >
              {copied === 'email' ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
            </button>
          </div>
          <a className="u-pill u-site" href={SITE_URL} onClick={() => ctaClick('go_company_site', 'utility_bar', SITE_URL)}>
            <CrawlupMark size={16} />
            <span>Go to CrawlUP.in</span>
          </a>
          <a className="u-wa" href={WA_LINK} target="_blank" rel="noopener noreferrer" onClick={() => whatsappContactClick('utility_bar')}>
            <WhatsAppIcon size={14} />
            <span>WhatsApp</span>
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </div>
      </div>
      <div className="nav-in">
        <Link className="brand" to="/" onClick={go} aria-label="CrawlUP Tenant OS, home">
          <CrawlupLogo variant="full" height={30} />
        </Link>
        <nav className="nav-links" aria-label="Main">
          {NAV.map((n) => n.items ? (
            <div className="nav-item" key={n.key} onMouseEnter={() => { if (window.matchMedia('(hover: hover)').matches) setOpen(n.key); }}>
              <button type="button" className="nav-btn" aria-expanded={open === n.key} aria-controls={`panel-${n.key}`} onClick={() => setOpen(open === n.key ? null : n.key)}>
                {n.label}<ChevronDown size={16} aria-hidden="true" />
              </button>
              <AnimatePresence>
                {open === n.key ? (
                  <motion.div id={`panel-${n.key}`} className="panel" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} transition={{ duration: 0.16 }} onMouseLeave={() => setOpen(null)}>
                    {n.items.map((it) => (
                      <Link key={it.title} to={it.to} onClick={go} className="panel-link">
                        <strong>{it.title}</strong><span>{it.text}</span>
                      </Link>
                    ))}
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </div>
          ) : (
            <Link key={n.key} className="nav-btn" to={n.to} onClick={go}>{n.label}</Link>
          ))}
        </nav>
        <div className="nav-cta">
          {showLogin ? <Magnetic as="a" className="btn ghost-dark" href={`${APP_URL}/login-tenant`} onClick={() => ctaClick('tenant_login', 'header', `${APP_URL}/login-tenant`)}>Tenant Login</Magnetic> : null}
          {showLogin ? <Magnetic as="a" className="btn ghost-dark" href={`${APP_URL}/login-host`} onClick={login}>Host Login</Magnetic> : null}
          <Magnetic as="button" type="button" className="btn primary glow" onClick={() => demo('header')}>Book Live Demo</Magnetic>
        </div>
        <button type="button" className="nav-burger" aria-label={mobile ? 'Close menu' : 'Open menu'} aria-expanded={mobile} aria-controls="mobile-menu" onClick={() => setMobile(!mobile)}>
          {mobile ? <X size={22} /> : <Menu size={22} />}
        </button>
      </div>
      <AnimatePresence>
        {mobile ? (
          <motion.div id="mobile-menu" className="mobile-menu" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }}>
            {NAV.map((n) => (
              <div key={n.key} className="mm-group">
                {n.items ? <p className="mm-title">{n.label}</p> : null}
                {(n.items || [{ title: n.label, to: n.to }]).map((it) => <Link key={it.title} to={it.to} onClick={go}>{it.title}</Link>)}
              </div>
            ))}
            <a className="btn ghost-dark block" href={SITE_URL} onClick={() => ctaClick('go_company_site', 'mobile_menu', SITE_URL)}>Go to CrawlUP.in</a>
            {showLogin ? <a className="btn ghost-dark block" href={`${APP_URL}/login-tenant`} onClick={() => ctaClick('tenant_login', 'mobile_menu', `${APP_URL}/login-tenant`)}>Tenant Login</a> : null}
            {showLogin ? <a className="btn ghost-dark block" href={`${APP_URL}/login-host`} onClick={login}>Host Login</a> : null}
            <button type="button" className="btn primary block" onClick={() => { go(); demo('mobile_menu'); }}>Book Live Demo</button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </header>
  );
}
