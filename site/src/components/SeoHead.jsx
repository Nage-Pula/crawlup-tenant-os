import { useEffect } from 'react';
import { OG_IMAGE, SITE, SITE_NAME, jsonLdString, routeFor } from '../seo-data.js';

function upsert(selector, create, attrs) {
  let el = document.head.querySelector(selector);
  if (!el) { el = document.createElement(create); document.head.appendChild(el); }
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
}
const meta = (key, name, content) => upsert(`meta[${key}="${name}"]`, 'meta', { [key]: name, content });

// Production hosts are indexed. Any other host (a staging copy, a client demo subdomain, a preview URL) is told not to be.
const PUBLIC_HOSTS = ['crawlup.in', 'www.crawlup.in', 'localhost', '127.0.0.1'];

// Per route head tags, set on the client. The same values are also written into each page's static HTML at build time (scripts/prerender-meta.js),
// so crawlers that do not run scripts still see them. One h1 per page is the page's own job.
export default function SeoHead({ path, noindex = false, title, description }) {
  useEffect(() => {
    const r = routeFor(path);
    const t = title || (r && r.title) || `Page not found | ${SITE_NAME}`;
    const d = description || (r && r.description) || 'This page does not exist. Go back to the CrawlUP IT Services home page.';
    const url = `${SITE}${path === '/' ? '/' : path}`;
    const hide = noindex || !r || !PUBLIC_HOSTS.includes(window.location.hostname);
    document.title = t;
    meta('name', 'description', d);
    meta('name', 'robots', hide ? 'noindex, nofollow' : 'index, follow, max-image-preview:large');
    upsert('link[rel="canonical"]', 'link', { rel: 'canonical', href: url });
    meta('property', 'og:type', 'website');
    meta('property', 'og:site_name', SITE_NAME);
    meta('property', 'og:locale', 'en_IN');
    meta('property', 'og:title', t);
    meta('property', 'og:description', d);
    meta('property', 'og:url', url);
    meta('property', 'og:image', OG_IMAGE);
    meta('property', 'og:image:width', '1200');
    meta('property', 'og:image:height', '630');
    meta('property', 'og:image:alt', `${SITE_NAME}: Rental OS and custom software`);
    meta('name', 'twitter:card', 'summary_large_image');
    meta('name', 'twitter:title', t);
    meta('name', 'twitter:description', d);
    meta('name', 'twitter:image', OG_IMAGE);
    document.head.querySelectorAll('script[data-seo]').forEach((n) => n.remove());
    jsonLdString(path).forEach((json) => {
      const s = document.createElement('script');
      s.type = 'application/ld+json'; s.setAttribute('data-seo', '1'); s.text = json;
      document.head.appendChild(s);
    });
  }, [path, noindex, title, description]);
  return null;
}
