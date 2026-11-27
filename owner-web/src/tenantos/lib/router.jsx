import { Link as AppLink } from 'react-router-dom';

// Stand in for the company site's tiny router. The landing lives in the owner app now, so a link either stays in the app
// (the landing itself, or an anchor on it) or goes to the company site on its own domain.
export const SITE_URL = 'https://crawlup.in';

// The landing is the owner app's address "/", so the company site's /tenant-os page is this page.
export const useRoute = () => ({ path: '/tenant-os', navigate: () => {} });

export function Link({ to, children, ...rest }) {
  const hash = to.includes('#') ? to.slice(to.indexOf('#')) : '';
  const path = to.split('#')[0];
  // /tenant-os#pg is an anchor on this page.
  if (path === '/tenant-os' && hash) return <a href={hash} {...rest}>{children}</a>;
  if (path === '/tenant-os' || path === '/') {
    if (!hash) return <AppLink to="/" {...rest}>{children}</AppLink>;
  }
  return <a href={`${SITE_URL}${to}`} {...rest}>{children}</a>;
}
