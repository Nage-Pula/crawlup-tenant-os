import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { confirmAuthenticator, disableAuthenticator, fetchMe, fetchSecurity, googleLink, setTwoFactorMethod, setupAuthenticator } from '../api/auth.js';
import Card from './Card.jsx';
import Button from './Button.jsx';
import Field from './Field.jsx';
import AuthenticatorQr from './AuthenticatorQr.jsx';
import BackupCodesModal from './BackupCodesModal.jsx';
import GoogleButton, { useAuthConfig } from './GoogleButton.jsx';

// Integrations > Sign in and security. Google Authenticator on or off any time, the second step after the password, and the Google account.
// Logging in is a password and nothing else unless a second step is switched on here.
function AuthenticatorCard({ security }) {
  const queryClient = useQueryClient();
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [codes, setCodes] = useState(null);
  const [turningOff, setTurningOff] = useState(false);
  const [password, setPassword] = useState('');
  const refresh = () => Promise.all([queryClient.invalidateQueries({ queryKey: ['security'] }), queryClient.invalidateQueries({ queryKey: ['me'] })]);
  const start = useMutation({ mutationFn: setupAuthenticator, onSuccess: (r) => { setSetup(r); setError(''); }, onError: (e) => setError(e.status === 409 ? 'The authenticator app is already on.' : e.message) });
  const confirm = useMutation({
    mutationFn: () => confirmAuthenticator({ code }),
    onSuccess: async (r) => { setSetup(null); setCode(''); setCodes(r.backup_codes || null); setError(''); await refresh(); },
    onError: (e) => setError(e.status === 400 ? 'That code is not right. Check the app and try the new code.' : e.status === 429 ? 'Too many wrong codes. Wait a few minutes.' : e.message),
  });
  const off = useMutation({
    mutationFn: () => disableAuthenticator({ password }),
    onSuccess: async () => { setTurningOff(false); setPassword(''); setError(''); await refresh(); },
    onError: (e) => setError(e.status === 403 ? 'That password is not right.' : e.message),
  });
  const on = Boolean(security.has_authenticator);

  return (
    <Card title="Google Authenticator">
      {codes && codes.length > 0 ? <BackupCodesModal codes={codes} onDone={() => setCodes(null)} /> : null}
      <div className="stack">
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {on && !turningOff ? (
          <>
            <p><span className="occ-chip occupied">On</span> You confirm each log in with the 6 digit code from your app. It also gets you back in if you forget your password.</p>
            <Button variant="ghost" onClick={() => { setError(''); setTurningOff(true); }}>Turn off</Button>
          </>
        ) : null}
        {on && turningOff ? (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); setError(''); off.mutate(); }} noValidate>
            <p className="muted">Type your password to turn the app off. Your recovery codes and trusted devices are removed too.</p>
            <Field label="Your password" type="password" autoComplete="current-password" maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} />
            <div className="row" style={{ gap: 8 }}>
              <Button type="submit" disabled={off.isPending || !password}>{off.isPending ? 'Please wait' : 'Turn off'}</Button>
              <Button variant="ghost" type="button" onClick={() => { setTurningOff(false); setPassword(''); setError(''); }}>Cancel</Button>
            </div>
          </form>
        ) : null}
        {!on && !setup ? (
          <>
            <p className="muted">Off. Add a code from Google Authenticator (or Authy) as a second step after your password. It works without network on your phone and costs nothing.</p>
            <Button disabled={start.isPending} onClick={() => { setError(''); start.mutate(); }}>{start.isPending ? 'Please wait' : 'Turn on'}</Button>
          </>
        ) : null}
        {!on && setup ? (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); setError(''); confirm.mutate(); }} noValidate>
            <p className="muted">Scan this with Google Authenticator, Microsoft Authenticator or Authy, then type the code it shows. It will appear as {setup.issuer || 'CrawlUP'} ({setup.account_label}).</p>
            <AuthenticatorQr uri={setup.otpauth_uri} secret={setup.secret} />
            <Field label="6 digit code from the app" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
            <Button type="submit" disabled={confirm.isPending || code.length !== 6}>{confirm.isPending ? 'Checking' : 'Turn on'}</Button>
            <button type="button" className="link-btn" onClick={() => { setSetup(null); setCode(''); setError(''); }}>Cancel</button>
          </form>
        ) : null}
      </div>
    </Card>
  );
}

const CHOICES = [
  { value: 'none', label: 'Password only', hint: 'Log in with your password. Nothing else is asked.' },
  { value: 'whatsapp_otp', label: 'Password and a WhatsApp code', hint: 'After the password, one 6 digit code is sent to your WhatsApp. It is sent only then, and only if you ask for it.' },
  { value: 'totp', label: 'Password and the authenticator app', hint: 'After the password, the code from Google Authenticator. Needs the app turned on above.', needsApp: true },
  { value: 'both', label: 'Password and either one', hint: 'You pick WhatsApp or the app each time you log in.', needsApp: true },
];

function SecondStepCard({ security }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: setTwoFactorMethod,
    onSuccess: async () => { setError(''); await queryClient.invalidateQueries({ queryKey: ['security'] }); },
    onError: (e) => setError(e.message),
  });
  const current = security.two_factor_method || 'none';
  const hasApp = Boolean(security.has_authenticator);
  const waOk = security.whatsapp_available !== false;
  return (
    <Card title="Second step at log in">
      <div className="stack">
        <p className="muted">A second step is optional. A new device does not need one unless you choose it here. A change applies from your next log in.</p>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {!waOk ? <p className="muted">Your number is not on WhatsApp, so the WhatsApp choices are off.</p> : null}
        {CHOICES.map((c) => (
          <label key={c.value} className="imp-check" style={{ alignItems: 'flex-start' }}>
            <input type="radio" name="second-step" checked={current === c.value} disabled={save.isPending || (c.needsApp && !hasApp) || ((c.value === 'whatsapp_otp' || c.value === 'both') && !waOk)}
              onChange={() => { setError(''); save.mutate(c.value); }} />
            <span><strong>{c.label}</strong><br /><span className="muted" style={{ fontSize: 14 }}>{c.hint}</span></span>
          </label>
        ))}
      </div>
    </Card>
  );
}

function GoogleCard({ me }) {
  const queryClient = useQueryClient();
  const cfg = useAuthConfig();
  const [error, setError] = useState('');
  const link = useMutation({
    mutationFn: googleLink,
    onSuccess: async () => { setError(''); await queryClient.invalidateQueries({ queryKey: ['me'] }); await queryClient.invalidateQueries({ queryKey: ['security'] }); },
    onError: (e) => setError(e.status === 409 ? e.message : e.message),
  });
  const google = me && me.user && me.user.google;
  const enabled = Boolean(cfg.data && cfg.data.google && cfg.data.google.enabled);
  return (
    <Card title="Google account">
      <div className="stack">
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {google && google.linked ? (
          <p><span className="occ-chip occupied">Connected</span> {google.email ? `Signed in with ${google.email}.` : 'A Google account is connected.'} You can log in with Google as well as your password.</p>
        ) : enabled ? (
          <>
            <p className="muted">Not connected. Connect your Google account so you can log in with it too.</p>
            <GoogleButton text="continue_with" disabled={link.isPending} onCredential={(credential) => { setError(''); link.mutate(credential); }} />
          </>
        ) : (
          <p className="muted">Not connected. Google sign in is not switched on on this server yet.</p>
        )}
      </div>
    </Card>
  );
}

export default function SecurityIntegrations() {
  const security = useQuery({ queryKey: ['security'], queryFn: fetchSecurity });
  const me = useQuery({ queryKey: ['me'], queryFn: fetchMe });
  if (!security.data) return security.isError ? <Card title="Sign in and security"><p className="muted">Could not load this. Try again in a moment.</p></Card> : null;
  return (
    <>
      <GoogleCard me={me.data} />
      <AuthenticatorCard security={security.data} />
      <SecondStepCard security={security.data} />
    </>
  );
}
