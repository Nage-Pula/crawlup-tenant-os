import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// Adds the analytics snippets to index.html from env vars (VITE_GTM_ID, VITE_GA4_ID, VITE_GSC_TOKEN). With none set, no analytics script is
// added at all. Consent Mode v2 defaults are always added first: analytics and ad storage stay denied until the visitor accepts.
function analyticsHtml(env) {
  const gtm = (env.VITE_GTM_ID || '').trim();
  const ga4 = (env.VITE_GA4_ID || '').trim();
  const gsc = (env.VITE_GSC_TOKEN || '').trim() || 'REPLACE_WITH_GOOGLE_SEARCH_CONSOLE_TOKEN';
  const safe = (v) => /^[A-Za-z0-9-]+$/.test(v);
  if ((gtm && !safe(gtm)) || (ga4 && !safe(ga4))) throw new Error('VITE_GTM_ID and VITE_GA4_ID may only contain letters, digits and hyphens');
  const consent = `<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('consent','default',{analytics_storage:'denied',ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',wait_for_update:500});try{if(localStorage.getItem('crawlup_consent')==='granted'){gtag('consent','update',{analytics_storage:'granted'})}}catch(e){}</script>`;
  let head = `<meta name="google-site-verification" content="${gsc}" />\n    ${consent}`;
  if (gtm) head += `\n    <script async>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${gtm}');</script>`;
  else if (ga4) head += `\n    <script async src="https://www.googletagmanager.com/gtag/js?id=${ga4}"></script>\n    <script>gtag('js',new Date());gtag('config','${ga4}');</script>`;
  const body = gtm ? `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${gtm}" height="0" width="0" style="display:none;visibility:hidden" title="Google Tag Manager"></iframe></noscript>` : '';
  return { head, body };
}

// A plain static build: dist/ can be served by nginx or any static host at crawlup.in. Nothing here touches the app (owner-web).
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    plugins: [
      react(),
      { name: 'crawlup-analytics', transformIndexHtml: (html) => { const a = analyticsHtml(env); return html.replace('<!--analytics-head-->', a.head).replace('<!--analytics-body-->', a.body); } },
    ],
    build: { target: 'es2020', sourcemap: false, chunkSizeWarningLimit: 400 },
  };
});
