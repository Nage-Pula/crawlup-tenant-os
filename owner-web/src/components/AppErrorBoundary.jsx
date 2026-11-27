import * as Sentry from '@sentry/react';

function Fallback({ resetError }) {
  return (
    <div role="alert" style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16, textAlign: 'center', fontFamily: 'system-ui, sans-serif' }}>
      <div style={{ maxWidth: 360 }}>
        <h1 style={{ fontSize: 20, marginBottom: 8 }}>Something went wrong</h1>
        <p style={{ color: '#666', marginBottom: 16 }}>The page hit an unexpected problem. Your data is safe. Try again, or reload the app.</p>
        <button type="button" onClick={resetError} style={{ padding: '10px 16px', marginRight: 8 }}>Try again</button>
        <button type="button" onClick={() => window.location.reload()} style={{ padding: '10px 16px' }}>Reload</button>
      </div>
    </div>
  );
}

export default function AppErrorBoundary({ children }) {
  return <Sentry.ErrorBoundary fallback={({ resetError }) => <Fallback resetError={resetError} />}>{children}</Sentry.ErrorBoundary>;
}
