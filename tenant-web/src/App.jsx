import { useEffect } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './state/AuthContext.jsx';
import { TenancyProvider } from './state/useTenancy.jsx';
import PwaStatus from './components/PwaStatus.jsx';
import Button from './components/Button.jsx';
import ErrorState from './components/ErrorState.jsx';
import { Spinner } from './components/Spinner.jsx';
import { getRuntimeConfig } from './lib/runtimeConfig.js';
import PageTracker from './components/PageTracker.jsx';
import ScreenBoundary from './components/ScreenBoundary.jsx';
import Login from './screens/Login.jsx';
import Home from './screens/Home.jsx';
import Dues from './screens/Dues.jsx';
import Pay from './screens/Pay.jsx';
import { Payments, Receipt } from './screens/Payments.jsx';
import Bills from './screens/Bills.jsx';
import Notices from './screens/Notices.jsx';
import Room from './screens/Room.jsx';
import { Requests, RequestDetail } from './screens/Requests.jsx';
import Profile from './screens/Profile.jsx';
import SetPassword from './screens/SetPassword.jsx';
import { getProfile } from './api/me.js';
import NotFound from './screens/NotFound.jsx';

// Never retry a 429 (a retry only adds to the pile) or a 401 (the client already tried one silent refresh); one retry for anything else.
const retryOnce = (count, error) => !(error && (error.status === 429 || error.status === 401)) && count < 1;
const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30 * 1000, retry: retryOnce, refetchOnWindowFocus: false, refetchIntervalInBackground: false } } });

function Protected() {
  const { token, status, retry } = useAuth();
  const location = useLocation();
  // A renter still on the starting password the host shared must choose their own before anything else opens. If the profile can not load, do not block.
  const profile = useQuery({ queryKey: ['profile'], queryFn: getProfile, enabled: Boolean(token) && status === 'authenticated' });
  if (!token) return <Navigate to="/" replace />;
  if (status === 'loading') return <div className="app-column"><Spinner label="Checking your session" /></div>;
  if (status === 'error') return <div className="app-column"><ErrorState title="Could not load your account" error={{ message: 'The server did not respond. Try again.' }} onRetry={retry} /></div>;
  if (status !== 'authenticated') return <Navigate to="/" replace />;
  const mustSet = Boolean(profile.data && profile.data.profile && profile.data.profile.password_is_shared);
  if (profile.isPending && profile.fetchStatus !== 'idle') return <div className="app-column"><Spinner label="Opening the app" /></div>;
  if (mustSet && location.pathname !== '/set-password') return <Navigate to="/set-password" replace />;
  if (!mustSet && location.pathname === '/set-password') return <Navigate to="/home" replace />;
  return <TenancyProvider><PageTracker /><ScreenBoundary label="This screen" resetKey={location.pathname}><Outlet /></ScreenBoundary></TenancyProvider>;
}

function Entry() {
  const { token, status } = useAuth();
  if (token && status === 'loading') return <div className="app-column"><Spinner label="Opening the app" /></div>;
  if (token && status === 'authenticated') return <Navigate to="/home" replace />;
  return <Login />;
}

// Tenant Login lives at https://<host>/login-tenant and the address bar must stay there. nginx answers that path with this app's index.html, so the
// bundle can be opened outside its /my/ base. There it shows only the sign in; once signed in it moves the renter into the app at <base>home.
const AT_LOGIN_TENANT = /^\/login-tenant\/?$/.test(window.location.pathname);

function LoginTenantEntry() {
  const { token, status } = useAuth();
  useEffect(() => { if (token && status !== 'loading') window.location.replace(`${import.meta.env.BASE_URL}home`); }, [token, status]);
  if (token) return <div className="app-column"><Spinner label="Opening the app" /></div>;
  return <Login />;
}

function Maintenance() {
  return (
    <div className="app-column"><div className="card center-block" role="alert">
      <h1 style={{ fontSize: 22 }}>Back in a few minutes</h1>
      <p className="muted">CrawlUP is down for a short maintenance. Your data is safe. Please try again soon.</p>
      <Button onClick={() => window.location.reload()}>Try again</Button>
    </div></div>
  );
}

export default function App() {
  if (getRuntimeConfig().MAINTENANCE_MODE === true) return <Maintenance />;
  if (AT_LOGIN_TENANT) {
    return (
      <QueryClientProvider client={queryClient}>
        <BrowserRouter basename="/">
          <AuthProvider>
            <Routes>
              <Route path="/login-tenant" element={<LoginTenantEntry />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    );
  }
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || '/'}>
        <AuthProvider>
          <Routes>
            <Route path="/" element={<Entry />} />
            <Route path="/login" element={<Navigate to="/" replace />} />
            <Route element={<Protected />}>
              <Route path="/set-password" element={<SetPassword />} />
              <Route path="/home" element={<Home />} />
              <Route path="/dues" element={<Dues />} />
              <Route path="/pay" element={<Pay />} />
              <Route path="/payments" element={<Payments />} />
              <Route path="/payments/:id" element={<Receipt />} />
              <Route path="/room" element={<Room />} />
              <Route path="/bills" element={<Bills />} />
              <Route path="/notices" element={<Notices />} />
              <Route path="/requests" element={<Requests />} />
              <Route path="/requests/:id" element={<RequestDetail />} />
              <Route path="/profile" element={<Profile />} />
            </Route>
            <Route path="*" element={<NotFound />} />
          </Routes>
        </AuthProvider>
        <PwaStatus />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
