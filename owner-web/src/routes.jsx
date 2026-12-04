import { lazy, Suspense, useState } from 'react';
import { Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './state/AuthContext.jsx';
import AppShell from './components/AppShell.jsx';
import { Spinner } from './components/Spinner.jsx';
import ErrorState from './components/ErrorState.jsx';
import Button from './components/Button.jsx';
import NotFound from './screens/NotFound.jsx';
import Login from './screens/Login.jsx';
import ForgotPassword from './screens/ForgotPassword.jsx';
import TenantEntry from './screens/TenantEntry.jsx';
import Register from './screens/Register.jsx';
import Dashboard from './screens/Dashboard.jsx';
import Rooms from './screens/Rooms.jsx';
import AddRoom from './screens/AddRoom.jsx';
import Rent from './screens/Rent.jsx';
import Activity from './screens/Activity.jsx';
import Tenant from './screens/Tenant.jsx';
import AddTenant from './screens/AddTenant.jsx';
import Assign from './screens/Assign.jsx';
import RecordPayment from './screens/RecordPayment.jsx';
import Receipt from './screens/Receipt.jsx';
import EndTenancy from './screens/EndTenancy.jsx';
import ChangeRent from './screens/ChangeRent.jsx';
import Tenants from './screens/Tenants.jsx';
import ImportTenants from './screens/ImportTenants.jsx';
import ImportHub from './screens/ImportHub.jsx';
import ImportStructure from './screens/ImportStructure.jsx';
import Reports from './screens/Reports.jsx';
import Verify from './screens/Verify.jsx';
import AddProperty from './screens/AddProperty.jsx';
import PropertySettings from './screens/PropertySettings.jsx';
import Team from './screens/Team.jsx';
import Bills from './screens/Bills.jsx';
import Requests from './screens/Requests.jsx';
import Megaphone from './screens/Megaphone.jsx';
import MeterReading from './screens/MeterReading.jsx';
import ScanMeter from './screens/ScanMeter.jsx';
import MonthlyStatement from './screens/MonthlyStatement.jsx';
import Expenses from './screens/Expenses.jsx';
import Integrations from './screens/Integrations.jsx';
import OnboardingForms from './screens/OnboardingForms.jsx';
import WhatsAppHub from './screens/WhatsAppHub.jsx';
import Account from './screens/Account.jsx';
import EmptyState from './components/EmptyState.jsx';
import { useSelectedProperty } from './state/useSelectedProperty.js';
import { useMediaQuery } from './lib/useMediaQuery.js';
import { isStandalone } from './lib/pwa.js';
import PxPageTracker from './components/PxPageTracker.jsx';
import ScreenBoundary from './components/ScreenBoundary.jsx';

// The Tenant OS showcase (signed out landing). Its own chunk, so owner screens do not download the showcase code.
const Landing = lazy(() => import('./tenantos/Landing.jsx'));

function Protected() {
  const { token, authStatus, user, status, logout, retry } = useAuth();
  const location = useLocation();

  // The strict gate: nothing below this line (no screen, so no query) mounts unless authStatus is 'authenticated'.
  // Signed out, or still in the second step: go to login and come back to this page afterwards.
  if (!token || authStatus !== 'authenticated') return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;

  if (status === 'loading') {
    return (
      <AppShell nav={false} side={false}>
        <Spinner label="Checking your session" />
      </AppShell>
    );
  }

  if (status === 'error') {
    return (
      <AppShell nav={false} side={false}>
        <ErrorState title="Could not load your account" error={{ message: 'The server did not respond. Try again.' }} onRetry={retry} />
      </AppShell>
    );
  }

  if (!user) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;

  if (user.role !== 'owner' && user.role !== 'staff') {
    return (
      <AppShell nav={false} side={false}>
        <div className="card center-block">
          <h2>Tenant app coming soon</h2>
          <p className="muted">This web app is for owners and staff. The tenant app is on its way.</p>
          <Button onClick={logout}>Log out</Button>
        </div>
      </AppShell>
    );
  }

  return <><PxPageTracker /><ScreenBoundary label="This screen" resetKey={location.pathname}><Outlet /></ScreenBoundary></>;
}

// Every working screen needs a property. An owner with none lands on the Add property wizard (first login, no Skip),
// staff are told to ask the owner.
function RequireProperty() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const { propertiesQuery, properties, inactiveProperties } = useSelectedProperty();

  if (propertiesQuery.isPending) {
    return (
      <AppShell nav={false} side={false}>
        <Spinner label="Loading your properties" />
      </AppShell>
    );
  }

  if (propertiesQuery.isError) {
    return (
      <AppShell nav={false} side={false}>
        <ErrorState error={propertiesQuery.error} onRetry={() => propertiesQuery.refetch()} />
      </AppShell>
    );
  }

  if (properties.length === 0 && inactiveProperties.length > 0) {
    // Every property is hidden. The settings screen (where they can be shown again) stays reachable, the rest says why it is empty.
    if (location.pathname === '/properties/settings') return <Outlet />;
    const owner = user && user.role === 'owner';
    return (
      <AppShell nav={false} side={false}>
        <EmptyState
          title="All your properties are inactive"
          text={owner ? 'Show a property again from Property settings to carry on.' : 'The owner has hidden every property. Ask the owner to show one again.'}
          action={owner ? <Link className="btn" to="/properties/settings">Open Property settings</Link> : <Button onClick={logout}>Log out</Button>}
        />
      </AppShell>
    );
  }

  if (properties.length === 0) {
    if (user && user.role === 'owner') return <Navigate to="/properties/new" replace state={{ first: true }} />;
    return (
      <AppShell nav={false} side={false}>
        <EmptyState
          title="No property yet"
          text="The owner has not added a property yet. Ask the owner to add one, then open this app again."
          action={<Button onClick={logout}>Log out</Button>}
        />
      </AppShell>
    );
  }

  return <Outlet />;
}

// Screens only the owner may use. Staff who open the address are told so, the API refuses them as well.
function OwnerOnly({ children }) {
  const { user } = useAuth();
  if (user && user.role === 'owner') return children;
  return (
    <AppShell nav={false}>
      <EmptyState icon="lock" title="Owner only" text="Only the owner of the account can do this." action={<Button onClick={() => window.history.back()}>Go back</Button>} />
    </AppShell>
  );
}

function TenantRoute() {
  const split = useMediaQuery('(min-width: 1024px)');
  return split ? <Tenants /> : <Tenant />;
}

// The address "/" (the app link). Signed out: the Tenant OS showcase. Signed in: the dashboard (the Add property wizard
// for an owner with no property, decided by RequireProperty). The installed app skips the showcase: it opens straight on login.
function Entry() {
  const { token, status } = useAuth();
  const [standalone] = useState(() => isStandalone());

  if (token) {
    // Wait for the saved session to be checked, so an expired one lands on the showcase and not on a bare login screen.
    if (status === 'loading') {
      return (
        <div className="app-column">
          <Spinner label="Opening the app" />
        </div>
      );
    }
    return <Navigate to="/home" replace />;
  }
  if (standalone) return <Navigate to="/login" replace />;
  return (
    <Suspense fallback={<div className="app-column"><Spinner label="Opening the app" /></div>}>
      <Landing />
    </Suspense>
  );
}

export default function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Entry />} />
      <Route path="/login" element={<Navigate to="/login-host" replace />} />
      <Route path="/login-host" element={<Login />} />
      <Route path="/login-tenant" element={<TenantEntry />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/register" element={<Register />} />
      <Route element={<Protected />}>
        <Route path="/properties/new" element={<AddProperty />} />
        <Route path="/account" element={<Account />} />
        <Route path="/team" element={<OwnerOnly><Team /></OwnerOnly>} />
        <Route element={<RequireProperty />}>
          <Route path="/home" element={<Dashboard />} />
          <Route path="/rooms" element={<Rooms />} />
          <Route path="/rooms/add" element={<AddRoom />} />
          <Route path="/rooms/:id/edit" element={<AddRoom />} />
          <Route path="/properties/settings" element={<PropertySettings />} />
          <Route path="/rent" element={<Rent />} />
          <Route path="/activity" element={<Activity />} />
          <Route path="/tenants" element={<Tenants />} />
          <Route path="/tenants/new" element={<AddTenant />} />
          <Route path="/tenants/import" element={<OwnerOnly><ImportTenants /></OwnerOnly>} />
          <Route path="/import" element={<OwnerOnly><ImportHub /></OwnerOnly>} />
          <Route path="/import/:kind" element={<OwnerOnly><ImportStructure /></OwnerOnly>} />
          <Route path="/tenancies/new" element={<Assign />} />
          <Route path="/tenancies/:id/pay" element={<RecordPayment />} />
          <Route path="/tenancies/:id/rent" element={<OwnerOnly><ChangeRent /></OwnerOnly>} />
          <Route path="/tenancies/:id/end" element={<OwnerOnly><EndTenancy /></OwnerOnly>} />
          <Route path="/payments/:id" element={<Receipt />} />
          <Route path="/tenants/:id" element={<TenantRoute />} />
          <Route path="/verify" element={<Verify />} />
          <Route path="/requests" element={<Requests />} />
          <Route path="/megaphone" element={<OwnerOnly><Megaphone /></OwnerOnly>} />
          <Route path="/expenses" element={<OwnerOnly><Expenses /></OwnerOnly>} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/reports/statement" element={<OwnerOnly><MonthlyStatement /></OwnerOnly>} />
          <Route path="/bills" element={<Bills />} />
          <Route path="/bills/:id" element={<Bills />} />
          <Route path="/meters" element={<MeterReading />} />
          <Route path="/meters/scan" element={<ScanMeter />} />
          {/* System logs live only in the platform Super Admin (/platform/logs). An old bookmark goes home. */}
          <Route path="/system-logs" element={<Navigate to="/home" replace />} />
          <Route path="/integrations" element={<OwnerOnly><Integrations /></OwnerOnly>} />
          <Route path="/onboarding-forms" element={<OwnerOnly><OnboardingForms /></OwnerOnly>} />
          <Route path="/whatsapp" element={<OwnerOnly><WhatsAppHub /></OwnerOnly>} />
        </Route>
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
