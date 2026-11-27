import { useState } from 'react';
import { Link } from '../lib/router.jsx';
import { analyticsConfigured, savedConsent, setConsent } from '../lib/analytics.js';

// Shown only when analytics is configured (VITE_GTM_ID or VITE_GA4_ID). With neither set the site loads no analytics and sets no cookies,
// so there is nothing to ask and the privacy page carries a one line cookie note instead.
export default function ConsentBanner() {
  const [choice, setChoice] = useState(() => savedConsent());
  if (!analyticsConfigured || choice) return null;
  const pick = (granted) => { setConsent(granted); setChoice(granted ? 'granted' : 'denied'); };
  return (
    <div className="consent-bar" role="region" aria-label="Cookie consent">
      <p>We would like to use analytics cookies to see which pages help. They stay off unless you accept. <Link to="/privacy-policy#cookies">Cookie note</Link></p>
      <div className="consent-btns">
        <button type="button" className="btn ghost-dark" onClick={() => pick(false)}>Decline</button>
        <button type="button" className="btn primary" onClick={() => pick(true)}>Accept analytics</button>
      </div>
    </div>
  );
}
