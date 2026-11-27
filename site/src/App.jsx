import { lazy, Suspense, useEffect, useState } from 'react';
import { MotionConfig } from 'framer-motion';
import Nav from './components/Nav.jsx';
import Footer from './components/Footer.jsx';
import Drawer from './components/Drawer.jsx';
import SeoHead from './components/SeoHead.jsx';
import ConsentBanner from './components/ConsentBanner.jsx';
import FloatingDemo from './components/FloatingDemo.jsx';
import FloatingWhatsApp from './components/FloatingWhatsApp.jsx';
import Hero from './components/Hero.jsx';
import { RouterProvider, useRoute } from './lib/router.jsx';
import { LEGAL } from './legalContent.js';
import { APP_URL } from './config.js';
import { routeFor } from './seo-data.js';

// Route level code splitting: each page is its own chunk. The home page loads the hero first and the rest as it arrives.
const HomePage = lazy(() => import('./pages/HomePage.jsx'));
const RentalOsPage = lazy(() => import('./pages/RentalOsPage.jsx'));
const SchoolOsPage = lazy(() => import('./pages/SchoolOsPage.jsx'));
const PortfolioPage = lazy(() => import('./pages/PortfolioPage.jsx'));
const ContactPage = lazy(() => import('./pages/ContactPage.jsx'));
const LegalPage = lazy(() => import('./pages/LegalPage.jsx'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage.jsx'));

const OLD_PRODUCT_PATHS = ['/rental-os', '/rental-saas', '/tenant-saas'];

function Routes({ onDemo }) {
  const { path } = useRoute();
  const old = OLD_PRODUCT_PATHS.includes(path);
  // The showcase now lives at the app's own address, so an old product path leaves the site.
  useEffect(() => { if (old) { window.location.replace(`${APP_URL}/`); } }, [old]);
  if (old) return null;
  if (path === '/') return <HomePage onDemo={onDemo} />;
  if (path === '/tenant-os') return <RentalOsPage onDemo={onDemo} />;
  if (path === '/school-os') return <SchoolOsPage />;
  if (path === '/portfolio') return <PortfolioPage onDemo={onDemo} />;
  if (path === '/contact') return <ContactPage />;
  if (LEGAL[path]) return <LegalPage path={path} />;
  return <NotFoundPage />;
}

function Shell() {
  const { path } = useRoute();
  const [drawer, setDrawer] = useState(null);
  const open = (service) => setDrawer({ service: service || null });
  const known = Boolean(routeFor(path));
  return (
    <>
      <SeoHead path={path} noindex={!known} />
      <a className="skip" href="#main">Skip to the content</a>
      <Nav onDemo={() => open()} />
      <main id="main">
        <Suspense fallback={path === '/' ? <Hero onDemo={() => open()} /> : <div className="lazy-gap" />}>
          <Routes onDemo={open} />
        </Suspense>
      </main>
      <Footer onDemo={open} />
      <Drawer state={drawer} onClose={() => setDrawer(null)} />
      <ConsentBanner />
      <FloatingDemo onDemo={open} />
      <FloatingWhatsApp />
    </>
  );
}

export default function App() {
  // reducedMotion="user": every transform and opacity animation is switched off when the visitor asks for less motion.
  return (
    <MotionConfig reducedMotion="user">
      <RouterProvider><Shell /></RouterProvider>
    </MotionConfig>
  );
}
