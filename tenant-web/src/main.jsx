import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import AppErrorBoundary from './components/AppErrorBoundary.jsx';
import { initSentry } from './lib/sentry.js';
import { loadRuntimeConfig } from './lib/runtimeConfig.js';
import './lib/install.js';
import { installRecovery } from './lib/recovery.js';
import './styles/tokens.css';
import './styles/base.css';
import './styles/sprint2.css';

installRecovery();

// Learn the runtime settings first (never longer than 2.5 s), so Sentry starts with the right DSN and a maintenance switch shows at once.
loadRuntimeConfig().then((cfg) => {
  initSentry(cfg.VITE_SENTRY_DSN_TENANT || cfg.VITE_SENTRY_DSN, cfg.VITE_SENTRY_TRACES_SAMPLE_RATE);
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode><AppErrorBoundary><App /></AppErrorBoundary></React.StrictMode>,
  );
});
