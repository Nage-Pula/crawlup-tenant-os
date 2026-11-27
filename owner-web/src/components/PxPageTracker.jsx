import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { startPxTracker, stopPxTracker, trackPageView } from '../lib/pxTracker.js';

// Mounted once inside the signed in area. Starts the tracker and reports each route as a page view with its time on page.
export default function PxPageTracker() {
  const { pathname } = useLocation();
  useEffect(() => { startPxTracker(); return stopPxTracker; }, []);
  useEffect(() => { trackPageView(pathname); }, [pathname]);
  return null;
}
