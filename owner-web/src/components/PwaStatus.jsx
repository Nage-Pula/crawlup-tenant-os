import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { isIos, isStandalone, readFlag, useOnlineStatus, writeFlag } from '../lib/pwa.js';
import Icon from './Icon.jsx';

const IOS_HINT_KEY = 'crawlup_ios_install_hint_dismissed';
const UPDATE_CHECK_MS = 60 * 60 * 1000;
// Home shows the iPhone steps in plain text, so the hint stays off Home. The login screens show it (iPhone has no install button there).
const NO_INSTALL_HINT = new Set(['/', '/login', '/otp']);

const swOptions = {
  onRegisteredSW(_url, registration) {
    if (!registration) return;
    setInterval(() => {
      if (window.navigator.onLine) registration.update().catch(() => {});
    }, UPDATE_CHECK_MS);
  },
};

// Offline notice, "update available" prompt and the one time iOS install hint.
// Lives at the app root so the offline and update notices also show on the login screens. The iOS install hint does not:
// it is kept off Home. It never reloads the page by itself.
export default function PwaStatus() {
  const online = useOnlineStatus();
  const { pathname } = useLocation();
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW(swOptions);
  const [iosHintDismissed, setIosHintDismissed] = useState(() => readFlag(IOS_HINT_KEY));

  // Development only: lets the layout guard (npm run check:320) show the update bar without a real service worker update.
  useEffect(() => {
    if (!import.meta.env.DEV) return undefined;
    const show = () => setNeedRefresh(true);
    window.addEventListener('crawlup:show-update', show);
    return () => window.removeEventListener('crawlup:show-update', show);
  }, [setNeedRefresh]);

  const showIosHint = !iosHintDismissed && isIos() && !isStandalone() && !NO_INSTALL_HINT.has(pathname);

  function dismissIosHint() {
    writeFlag(IOS_HINT_KEY);
    setIosHintDismissed(true);
  }

  const visible = !online || needRefresh || showIosHint;

  if (!visible) return null;

  return (
    <div className="pwa-stack">
      {!online ? (
        <div className="pwa-pill" role="status">
          <Icon name="alert" size={16} />
          You are offline
        </div>
      ) : null}
      {needRefresh ? (
        <div className="pwa-bar" role="status">
          <span>Update available</span>
          <button type="button" className="pwa-action" onClick={() => updateServiceWorker(true)}>Reload</button>
          <button type="button" className="pwa-later" onClick={() => setNeedRefresh(false)}>Later</button>
        </div>
      ) : null}
      {showIosHint ? (
        <div className="pwa-bar hint" role="note">
          <span>Share, then Add to Home Screen</span>
          <button type="button" className="pwa-close" aria-label="Dismiss" onClick={dismissIosHint}>
            <Icon name="x" size={18} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
