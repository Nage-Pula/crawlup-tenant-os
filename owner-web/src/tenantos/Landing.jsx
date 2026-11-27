import { useEffect, useState } from 'react';
import { MotionConfig } from 'framer-motion';
import Nav from './components/Nav.jsx';
import Footer from './components/Footer.jsx';
import Drawer from './components/Drawer.jsx';
import FloatingDemo from './components/FloatingDemo.jsx';
import FloatingWhatsApp from './components/FloatingWhatsApp.jsx';
import TenantOsLanding from './TenantOsLanding.jsx';
import './showcase.css';
import './showcase-isolation.css';

// The signed out page at "/" of tenant.crawlup.in: the Tenant OS showcase (the same page as the company site's old /tenant-os).
// Everything inside .ts is the showcase's own look. Its stylesheet (showcase.css) is scoped to .ts so the app screens are untouched.
// Host Login goes to the owner login, Tenant Login to the "launching soon" screen. Book Live Demo, the floating demo button and the
// floating WhatsApp button work as on the company site (the lead form posts to the same public leads endpoint).

const TITLE = 'CrawlUP Tenant OS | Rent operations for PGs, apartments and shops';
const DESCRIPTION = 'Zero commission, WhatsApp first rent operations for PGs, apartments and shops in India. Rent goes straight to your UPI and tenants need no app.';

function usePageMeta() {
  useEffect(() => {
    const previousTitle = document.title;
    let meta = document.querySelector('meta[name="description"]');
    const created = !meta;
    const previous = meta ? meta.getAttribute('content') : null;
    if (!meta) { meta = document.createElement('meta'); meta.setAttribute('name', 'description'); document.head.appendChild(meta); }
    document.title = TITLE;
    meta.setAttribute('content', DESCRIPTION);
    return () => {
      document.title = previousTitle;
      if (created) meta.remove();
      else if (previous !== null) meta.setAttribute('content', previous);
    };
  }, []);
}

export default function Landing() {
  usePageMeta();
  const [drawer, setDrawer] = useState(null);
  const onDemo = (service) => setDrawer({ service: service || null });
  return (
    <MotionConfig reducedMotion="user">
      <div className="ts">
        <a className="skip" href="#main">Skip to the content</a>
        <Nav onDemo={onDemo} />
        <main id="main">
          <TenantOsLanding onDemo={onDemo} />
        </main>
        <Footer onDemo={onDemo} />
        <Drawer state={drawer} onClose={() => setDrawer(null)} />
        <FloatingDemo onDemo={onDemo} />
        <FloatingWhatsApp />
      </div>
    </MotionConfig>
  );
}
