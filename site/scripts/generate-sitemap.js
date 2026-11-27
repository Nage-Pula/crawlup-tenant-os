// Writes public/sitemap.xml from the route list in src/seo-data.js. Runs first in `npm run build`, so the file is always current.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ROUTES, SITE } from '../src/seo-data.js';

const out = fileURLToPath(new URL('../public/sitemap.xml', import.meta.url));
// The date the public pages were last changed. Move it when a page really changes (or set SITEMAP_LASTMOD for one build).
const lastmod = process.env.SITEMAP_LASTMOD || '2026-11-26';
const loc = (p) => `${SITE}${p === '/' ? '/' : p}`;
// /tenant-os is a real page of this site (the product page), so it is listed. /tenant-saas, /rental-os and /rental-saas are not pages: they
// send the visitor to the app, so they stay out of the sitemap.
const LISTED = ROUTES;
const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${LISTED.map((r) => `  <url>\n    <loc>${loc(r.path)}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>${r.changefreq}</changefreq>\n    <priority>${r.priority}</priority>\n  </url>`).join('\n')}\n</urlset>\n`;
writeFileSync(out, xml);
console.log(`sitemap.xml written with ${LISTED.length} urls`);
