import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from './state/AuthContext.jsx';
import AppRoutes from './routes.jsx';
import PwaStatus from './components/PwaStatus.jsx';
import PayPage from './screens/PayPage.jsx';
import PlatformApp from './platform/PlatformApp.jsx';
import SupportBanner from './platform/SupportBanner.jsx';
import PlanLimitModal from './components/PlanLimitModal.jsx';
import { getRuntimeConfig } from './lib/runtimeConfig.js';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30 * 1000,
      retry: 1,
      refetchOnWindowFocus: false,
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
          {/* CrawlUP staff area: its own login and token, never an owner session. */}
          <Route path="/platform/*" element={<PlatformApp />} />
          <Route path="*" element={<AuthProvider><SupportBanner /><AppRoutes /><PlanLimitModal /></AuthProvider>} />
        </Routes>
        <PwaStatus />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
