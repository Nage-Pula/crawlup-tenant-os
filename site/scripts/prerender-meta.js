// After `vite build`: writes one HTML file per route (dist/rental-os/index.html and so on) with that route's own title, description,
// canonical, robots, social tags and JSON-LD already in the head. Crawlers and link previews that do not run scripts then see the right tags.
// The React app still takes over in the browser. Any host that serves dist/<path>/index.html for /<path> works (nginx try_files, Vercel, Netlify).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { OG_IMAGE, ROUTES, SITE, SITE_NAME, jsonLdString } from '../src/seo-data.js';

const dist = (p) => fileURLToPath(new URL(`../dist/${p}`, import.meta.url));
const base = readFileSync(dist('index.html'), 'utf8');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const START = '<!--seo:start-->';
const END = '<!--seo:end-->';
if (!base.includes(START) || !base.includes(END)) throw new Error('seo markers missing from dist/index.html');

function block(r) {
  const url = `${SITE}${r.path === '/' ? '/' : r.path}`;
  const t = esc(r.title); const d = esc(r.description);
  const ld = jsonLdString(r.path).map((j) => `<script type="application/ld+json" data-seo="1">${j.replace(/</g, '\\u003c')}</script>`);
  return [
    `<title>${t}</title>`,
    `<meta name="description" content="${d}" />`,
    '<meta name="robots" content="index, follow, max-image-preview:large" />',
    `<link rel="canonical" href="${url}" />`,
    '<meta property="og:type" content="website" />',
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    '<meta property="og:locale" content="en_IN" />',
    `<meta property="og:title" content="${t}" />`,
    `<meta property="og:description" content="${d}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:image" content="${OG_IMAGE}" />`,
    '<meta property="og:image:width" content="1200" />',
    '<meta property="og:image:height" content="630" />',
    `<meta property="og:image:alt" content="${SITE_NAME}: Rental OS and custom software" />`,
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${t}" />`,
    `<meta name="twitter:description" content="${d}" />`,
    `<meta name="twitter:image" content="${OG_IMAGE}" />`,
    ...ld,
  ].join('\n    ');
}

for (const r of ROUTES) {
  const html = base.replace(new RegExp(`${START}[\\s\\S]*${END}`), `${START}\n    ${block(r)}\n    ${END}`);
  if (r.path !== '/') mkdirSync(dist(r.path.slice(1)), { recursive: true });
  writeFileSync(dist(r.path === '/' ? 'index.html' : `${r.path.slice(1)}/index.html`), html);
}
console.log(`per route head written for ${ROUTES.length} routes`);
