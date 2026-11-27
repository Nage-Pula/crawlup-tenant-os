import { useState } from 'react';
import { useAuth } from '../state/AuthContext.jsx';
import { clearToken, getToken } from '../api/client.js';
import { endSupport } from './api.js';

// The persistent red bar of a read only support session. Exit ends the session on the server and goes back to the platform area.
export default function SupportBanner() {
  const { support, account } = useAuth();
  const [busy, setBusy] = useState(false);
  if (!support) return null;
  async function exit() {
    setBusy(true);
    try { await endSupport(getToken()); } catch { /* already ended or expired: leave anyway */ }
    clearToken();
    window.location.assign(`${import.meta.env.BASE_URL}platform`);
  }
  return (
    <div className="support-banner" role="alert">
      <span className="wrap-any">Viewing <strong>{(account && account.name) || support.account_name}</strong> as support, read only.</span>
      <button type="button" className="support-exit" disabled={busy} onClick={exit}>{busy ? 'Ending' : 'Exit'}</button>
    </div>
  );
}
