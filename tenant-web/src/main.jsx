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

// Render at once. The runtime settings (Sentry DSN, maintenance switch) load beside it and are applied when they arrive: a start never waits for them.
ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode><AppErrorBoundary><App /></AppErrorBoundary></React.StrictMode>,
);
loadRuntimeConfig().then((cfg) => initSentry(cfg.VITE_SENTRY_DSN_TENANT || cfg.VITE_SENTRY_DSN, cfg.VITE_SENTRY_TRACES_SAMPLE_RATE));
