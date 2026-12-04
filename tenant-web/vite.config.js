import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

function normalizeBase(value) {
  let base = value || '/';
  if (!base.startsWith('/')) base = '/' + base;
  if (!base.endsWith('/')) base += '/';
  return base;
}

function htaccessPlugin(base) {
  let outDir = 'dist';
  return {
    name: 'crawlup-htaccess',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const rules = [
        '<IfModule mod_mime.c>',
        '  AddType application/manifest+json .webmanifest',
        '</IfModule>',
        '',
        '# The service worker and the files that decide what is cached are always revalidated, so a new release is seen at once.',
        '<IfModule mod_headers.c>',
        '  <FilesMatch "^(sw\\.js|index\\.html|offline\\.html|manifest\\.webmanifest)$">',
        '    Header set Cache-Control "no-cache"',
        '  </FilesMatch>',
        '</IfModule>',
        '',
        '<IfModule mod_rewrite.c>',
        '  RewriteEngine On',
        `  RewriteBase ${base}`,
        '  RewriteRule ^index\\.html$ - [L]',
        '  # The PWA files are real files and are never rewritten to the app page (a worker or manifest served as HTML is rejected).',
        '  RewriteRule ^(sw\\.js|manifest\\.webmanifest|offline\\.html|apple-touch-icon\\.png|pwa-[a-z0-9x-]+\\.png)$ - [L]',
        '  # A built file that no longer exists is a real 404, never the app page (an old script must not come back as HTML).',
        '  RewriteRule ^assets/ - [L]',
        '  RewriteCond %{REQUEST_FILENAME} !-f',
        '  RewriteCond %{REQUEST_FILENAME} !-d',
        `  RewriteRule . ${base}index.html [L]`,
        '</IfModule>',
        '',
      ].join('\n');
      writeFileSync(resolve(outDir, '.htaccess'), rules);
    },
  };
}


// Guard: crawlup.in and www.crawlup.in are the static company site, never an API. A build pointed there ships an app whose every call is blocked by CORS
// (this happened with VITE_API_BASE_URL=https://crawlup.in). Use the same origin https://tenant.crawlup.in or https://api.crawlup.in. deploy/aws/deploy.sh sets the right values.
function assertApiBase(mode, value) {
  if (mode !== 'production' || !value) return;
  let host = '';
  try { host = new URL(value).hostname.toLowerCase(); } catch { throw new Error('VITE_API_BASE_URL is not a valid URL: ' + value); }
  if (host === 'crawlup.in' || host === 'www.crawlup.in') {
    throw new Error('VITE_API_BASE_URL=' + value + ' is the company site, not the API. Use https://tenant.crawlup.in (same origin) or https://api.crawlup.in. Build stopped.');
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  assertApiBase(mode, env.VITE_API_BASE_URL);
  // Host agnostic: the base path (VITE_BASE_PATH) and the API (VITE_API_BASE_URL) are chosen at build time, never hardcoded.
  const base = normalizeBase(env.VITE_BASE_PATH);
  return {
    base,
    plugins: [
      react(),
      VitePWA({
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.js',
        registerType: 'prompt',
        injectRegister: false,
        includeManifestIcons: false,
        manifest: {
          id: base,
          name: 'CrawlUP for Tenants',
          short_name: 'CrawlUP Tenant',
          description: 'See your rent, pay, and send requests to your host',
          start_url: base,
          scope: base,
          display: 'standalone',
          orientation: 'any',
          theme_color: '#064E3B',
          background_color: '#F4FAF7',
          icons: [
            { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: 'pwa-maskable-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        injectManifest: {
          globPatterns: ['**/*.{js,css,html,png}'],
          maximumFileSizeToCacheInBytes: 2 * 1024 * 1024,
        },
        devOptions: { enabled: false },
      }),
      htaccessPlugin(base),
    ],
    server: {
      port: 5174,
      proxy: {
        '/api': { target: process.env.DEV_API || 'http://localhost:4000', changeOrigin: true },
      },
    },
  };
});
