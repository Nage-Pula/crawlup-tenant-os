import { useEffect, useState, useSyncExternalStore } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './state/AuthContext.jsx';
import { TenancyProvider } from './state/useTenancy.jsx';
import PwaStatus from './components/PwaStatus.jsx';
import Button from './components/Button.jsx';
import ErrorState from './components/ErrorState.jsx';
import { Spinner } from './components/Spinner.jsx';
import { getRuntimeConfig, subscribeRuntimeConfig } from './lib/runtimeConfig.js';
import { getToken, setActiveTenancy } from './api/client.js';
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
import { getHome, getProfile } from './api/me.js';
import NotFound from './screens/NotFound.jsx';

// Never retry a 429 (a retry only adds to the pile) or a 401 (the client already tried one silent refresh); one retry for anything else.
const retryOnce = (count, error) => !(error && (error.status === 429 || error.status === 401)) && count < 1;
const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30 * 1000, retry: retryOnce, refetchOnWindowFocus: false, refetchIntervalInBackground: false } } });

// Start the calls the first screen needs the moment the app loads, beside /auth/me, instead of one after the other (me, then profile, then home).
// They fill the same query keys the screens read, so the screens find the answer already on its way. Skipped on /login-tenant, which only signs in.
function warmUp() {
  if (!getToken() || /^\/login-tenant\/?$/.test(window.location.pathname)) return;
  let picked = null;
  try { picked = sessionStorage.getItem('crawlup_tenancy'); } catch { /* ignore */ }
  setActiveTenancy(picked);
  queryClient.prefetchQuery({ queryKey: ['profile'], queryFn: getProfile });
  queryClient.prefetchQuery({ queryKey: ['home', picked], queryFn: () => getHome(picked || undefined), retry: 0 });
}
warmUp();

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

// After a sign in the renter moves into the app WITHOUT a page reload: the address becomes <base>home and the app's own router takes over, with the
// same session and the same data. (A reload here used to repeat every start up call, which is what made the first screen after sign in so slow.)
function LoginTenantEntry({ onEnter }) {
  const { token } = useAuth();
  useEffect(() => {
    if (!token) return;
    window.history.replaceState(null, '', `${import.meta.env.BASE_URL}home`);
    onEnter();
  }, [token, onEnter]);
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
  const cfg = useSyncExternalStore(subscribeRuntimeConfig, getRuntimeConfig);
  const [atLogin, setAtLogin] = useState(AT_LOGIN_TENANT);
  if (cfg.MAINTENANCE_MODE === true) return <Maintenance />;
  // One provider tree for both: the session survives the move from /login-tenant into the app.
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        {atLogin ? (
          <BrowserRouter basename="/">
            <Routes>
              <Route path="/login-tenant" element={<LoginTenantEntry onEnter={() => { warmUp(); setAtLogin(false); }} />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </BrowserRouter>
        ) : (
          <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '') || '/'}>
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
            <PwaStatus />
          </BrowserRouter>
        )}
      </AuthProvider>
    </QueryClientProvider>
  );
}
