import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from './state/AuthContext.jsx';
import AppRoutes from './routes.jsx';
import PwaStatus from './components/PwaStatus.jsx';
import PayPage from './screens/PayPage.jsx';
import JoinPage from './screens/JoinPage.jsx';
import PlatformApp from './platform/PlatformApp.jsx';
import SupportBanner from './platform/SupportBanner.jsx';
import PlanLimitModal from './components/PlanLimitModal.jsx';
import { getRuntimeConfig } from './lib/runtimeConfig.js';
import { AuthStore } from './state/authStore.js';

// Queries that work without an owner session: the tenant pay page, the onboarding form (/join), the sign in config, and the platform area (its own login).
const isPublicQuery = (key) => Array.isArray(key) && (key[0] === 'public-pay' || key[0] === 'public-join' || key[0] === 'auth-config' || String(key[0]).startsWith('plat-'));

// Never retry a 429 (a retry only adds to the pile) or a 401 (the client already tried one silent refresh); one retry for anything else.
const retryOnce = (count, error) => !(error && (error.status === 429 || error.status === 401)) && count < 1;

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Global gate: no owner query (dashboard, properties, activity...) may run while authStatus is not 'authenticated'.
      enabled: (query) => isPublicQuery(query.queryKey) || AuthStore.getStatus() === 'authenticated',
      staleTime: 30 * 1000,
      retry: retryOnce,
      refetchOnWindowFocus: false,
      // Polling (the bell, the counts) pauses while the tab is hidden.
      refetchIntervalInBackground: false,
    },
  },
});

function Maintenance() {
  return (
    <div className="plat plat-login">
      <div className="card plat-form" role="alert">
        <h1 style={{ fontSize: 22 }}>Back in a few minutes</h1>
        <p className="muted">CrawlUP is down for a short maintenance. Your data is safe. Please try again soon.</p>
        <button type="button" className="btn" onClick={() => window.location.reload()}>Try again</button>
      </div>
    </div>
  );
}

export default function App() {
  // The platform area stays open so staff can switch maintenance off.
  const inMaintenance = getRuntimeConfig().MAINTENANCE_MODE === true && !window.location.pathname.includes('/platform');
  if (inMaintenance) return <Maintenance />;
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || '/'}>
        <Routes>
          {/* The tenant's pay page is outside the login shell: no AuthProvider, so nothing about a session is read or sent. */}
          <Route path="/pay/:token" element={<PayPage />} />
          {/* The tenant onboarding form: public, no AuthProvider, so no session is read or sent. */}
          <Route path="/join/:slug" element={<JoinPage />} />
          {/* CrawlUP staff area: its own login and token, never an owner session. */}
          <Route path="/platform/*" element={<PlatformApp />} />
          <Route path="*" element={<AuthProvider><SupportBanner /><AppRoutes /><PlanLimitModal /></AuthProvider>} />
        </Routes>
        <PwaStatus />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
