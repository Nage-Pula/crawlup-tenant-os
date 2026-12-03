import { Link } from 'react-router-dom';
import CrawlupLogo from './CrawlupLogo.jsx';
import FloatingWhatsApp from './FloatingWhatsApp.jsx';
import { AUTH_SUPPORT } from '../lib/authSupport.js';
import { isStandalone } from '../lib/pwa.js';
import { useInstall } from '../lib/install.js';
import '../styles/auth-shell.css';
import './AuthLayout.css';

// The one layout every sign in screen uses: a centered card on a plain page, brand mark above it, support and legal links below it.
// Host Login and Tenant Login render this same markup (tenant-web/src/components/AuthLayout.jsx is a copy of this file: change both).
// back: optional { to | href, label }. extra: anything that floats over the page (a modal). label: the card's aria-label.
// Inside the card, last: the install banner, only while the browser offers the install prompt. The floating WhatsApp button stays, and the page
// reserves room under the footer for it (AuthLayout.css), so it never covers the Log in button, the links or the banner.
export default function AuthLayout({ children, back = null, label, extra = null }) {
  const { canInstall, promptInstall } = useInstall();
  return (
    <div className="auth-shell">
      {extra}
      <div className="auth-shell-inner">
        <div className="auth-shell-brand">
          {back ? (back.to
            ? <Link to={back.to} className="auth-shell-back">{'←'} {back.label}</Link>
            : <a href={back.href} className="auth-shell-back">{'←'} {back.label}</a>) : null}
          <CrawlupLogo variant="tenant" height={40} theme="light" />
        </div>
        <section className="auth-shell-card" aria-label={label}>
          {children}
          {canInstall && !isStandalone() ? (
            <div className="auth-pwa-pill">
              <span>Install CrawlUP PWA for offline access</span>
              <button type="button" className="auth-pwa-btn" onClick={promptInstall}>Install App</button>
            </div>
          ) : null}
        </section>
        <footer className="auth-shell-foot">
          <div className="auth-support">
            <span>Need help?</span>
            <a href={AUTH_SUPPORT.whatsappUrl} target="_blank" rel="noopener noreferrer">WhatsApp {AUTH_SUPPORT.phoneDisplay}</a>
          </div>
          <div className="auth-legal">
            <a href={AUTH_SUPPORT.privacyUrl}>Privacy Policy</a>
            <a href={AUTH_SUPPORT.termsUrl}>Terms of Service</a>
          </div>
          <p>By continuing you agree to the Terms and Privacy Policy</p>
        </footer>
      </div>
      <FloatingWhatsApp />
    </div>
  );
}
