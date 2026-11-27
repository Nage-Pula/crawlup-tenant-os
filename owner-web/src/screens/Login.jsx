import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { loginPassword, loginTrusted, requestOtp } from '../api/auth.js';
import { useAuth } from '../state/AuthContext.jsx';
import { PHONE_MESSAGE, normalizePhone, phoneHint } from '../lib/phone.js';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import CrawlupLogo from '../components/CrawlupLogo.jsx';
import FloatingWhatsApp from '../components/FloatingWhatsApp.jsx';
import { isStandalone } from '../lib/pwa.js';
import { useInstall } from '../lib/install.js';
import { returnFrom } from '../lib/returnTo.js';

export default function Login() {
  const { token, status, signIn } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const initialMode = location.pathname === '/login-tenant' || params.get('mode') === 'tenant' ? 'tenant' : 'owner';
  const [portalMode, setPortalMode] = useState(initialMode);

  useEffect(() => {
    if (location.pathname === '/login-tenant' || params.get('mode') === 'tenant') {
      setPortalMode('tenant');
    } else if (location.pathname === '/login-host') {
      setPortalMode('owner');
    }
  }, [location.pathname, location.search]);
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [usePassword, setUsePassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [accounts, setAccounts] = useState(null);
  // After a right password, someone with an authenticator app is asked for the app code (or a recovery code), unless this browser is trusted.
  const [needCode, setNeedCode] = useState(false);
  const [code, setCode] = useState('');
  const [trust, setTrust] = useState(false);
  const { canInstall, promptInstall } = useInstall();
  const notice = location.state && location.state.notice;
  const from = returnFrom(location);

  if (token && status === 'authenticated') return <Navigate to={from || '/home'} replace />;

  const phoneError = phoneHint(phone);
  const isTenant = portalMode === 'tenant';

  async function sendOtp(e) {
    e.preventDefault();
    if (isTenant) {
      setError('');
      setInfo('Tenant sign in is launching soon. Please check back shortly.');
      return;
    }
    const normalized = normalizePhone(phone);
    if (!normalized) {
      setError(PHONE_MESSAGE);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await requestOtp(normalized);
      // A browser trusted for 30 days skips the code. If the server then refuses (revoked, expired, several accounts) the code screen opens.
      if (res.method === 'trusted') {
        try {
          signIn(await loginTrusted({ phone: normalized }));
          navigate(from || '/home', { replace: true });
          return;
        } catch {
          navigate('/otp', { state: { phone: normalized, method: 'authenticator', methods: res.methods || [], from } });
          return;
        }
      }
      navigate('/otp', { state: { phone: normalized, devCode: res.devCode || null, method: res.method || 'sms', methods: res.methods || [], from } });
    } catch (err) {
      if (err.status === 429) setError('Too many OTP requests. Please wait a minute and try again.');
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitPassword(e, ownerAccountPublicId) {
    if (e) e.preventDefault();
    const normalized = normalizePhone(phone);
    if (!normalized) {
      setError(PHONE_MESSAGE);
      return;
    }
    if (!password) {
      setError('Enter your password.');
      return;
    }
    if (needCode && !code.trim()) {
      setError('Enter the code from your authenticator app, or a recovery code.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await loginPassword({ phone: normalized, password, ownerAccountPublicId, code: needCode ? code.trim() : undefined, trustDevice: needCode && trust });
      if (res.totp_required) {
        setNeedCode(true);
        return;
      }
      signIn(res);
      navigate(from || '/home', { replace: true });
    } catch (err) {
      if (err.status === 409 && err.body && Array.isArray(err.body.accounts)) {
        setAccounts(err.body.accounts);
      } else if (err.status === 401 && needCode) {
        setError('That code is incorrect or has expired. Check the app and try again.');
      } else if (err.status === 401) {
        setError('Incorrect phone number or password.');
      } else {
        setError(err.message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`app-column auth-split${isTenant ? ' tenant-theme' : ''}`}>
      <div className="auth-page">
        <header className="auth-hero" data-overlap-ok="the card below is meant to tuck under the rounded hero; the guard still checks the hero content against it">
          {isStandalone() ? null : (
            <Link to="/" className="icon-btn glass auth-back" aria-label="Back to home">
              <Icon name="chevronLeft" />
            </Link>
          )}
          <Link to="/" className="auth-back-link">
            ← Back to Tenant OS
          </Link>
          <div className="logo-box logo-svg">
            <CrawlupLogo variant="tenant" height={40} />
          </div>
          <h1 className="hero-mobile">{isTenant ? 'Tenant Portal' : 'Host Portal'}</h1>
          <p className="hero-mobile">
            {isTenant ? 'Check rent dues, UPI QR & receipts' : 'Log in with your mobile number'}
          </p>
          <div key={portalMode} className="brand-copy auth-animate-in">
            <h2>{isTenant ? 'Tenant rent & receipt portal' : 'PG and rental management'}</h2>
            <p>
              {isTenant
                ? 'Pay directly via UPI with zero gateway fee, view your deposit, and download monthly rent receipts.'
                : 'Rooms, beds, tenants and rent in one place, built for hosts & owners in India.'}
            </p>
          </div>
          <div key={`w-${portalMode}`} className="auth-float-widgets auth-animate-in" aria-hidden="true">
            {isTenant ? (
              <>
                <div className="auth-widget w-green">
                  <span className="widget-dot green" />
                  <span>Direct UPI QR • ₹0 Convenience Fee</span>
                </div>
                <div className="auth-widget w-blue">
                  <span className="widget-dot blue" />
                  <span>Instant PDF Rent &amp; Deposit Receipts</span>
                </div>
                <div className="auth-widget w-orange">
                  <span className="widget-dot orange" />
                  <span>WhatsApp Reminders &amp; Maintenance Log</span>
                </div>
              </>
            ) : (
              <>
                <div className="auth-widget w-green">
                  <span className="widget-dot green" />
                  <span>Live Occupancy Pulse • Real-time bed &amp; flat status</span>
                </div>
                <div className="auth-widget w-blue">
                  <span className="widget-dot blue" />
                  <span>Instant UPI Verification • 12-Digit AI OCR</span>
                </div>
                <div className="auth-widget w-orange">
                  <span className="widget-dot orange" />
                  <span>WhatsApp Automation • Zero Tenant App Needed</span>
                </div>
              </>
            )}
          </div>
        </header>

        <section className="auth-card glass-auth-card" aria-label="Log in">
          <div className="auth-mode-tabs" role="tablist" aria-label="Login portal type">
            <button
              type="button"
              role="tab"
              aria-selected={!isTenant}
              className={`auth-mode-tab${!isTenant ? ' on' : ''}`}
              onClick={() => { setPortalMode('owner'); setError(''); navigate('/login-host', { replace: true }); }}
            >
              Host Login
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isTenant}
              className={`auth-mode-tab${isTenant ? ' on tenant' : ''}`}
              onClick={() => { setPortalMode('tenant'); setError(''); navigate('/login-tenant', { replace: true }); }}
            >
              Tenant Login
            </button>
          </div>

          <div key={`t-${portalMode}`} className="card-title auth-animate-in">
            <h1>{isTenant ? 'Tenant Login' : 'Host Login'}</h1>
            <p>
              {isTenant
                ? 'Sign in with your registered mobile number'
                : 'Log in with your host mobile number'}
            </p>
          </div>

          {notice ? <div className="inline-info" role="status">{notice}</div> : null}
          {info && isTenant ? <div className="inline-info" role="status">{info}</div> : null}
          {error ? <div className="inline-error" role="alert">{error}</div> : null}

          {accounts ? (
            <div className="stack">
              <h2 style={{ fontSize: 18 }}>Choose an account</h2>
              <p className="muted">This phone number belongs to more than one account.</p>
              {accounts.map((a) => (
                <Button
                  key={a.public_id}
                  variant="ghost"
                  block
                  disabled={busy}
                  onClick={() => submitPassword(null, a.public_id)}
                >
                  {a.name}{a.role ? ` (${a.role})` : ''}
                </Button>
              ))}
              <button type="button" className="link-btn" onClick={() => setAccounts(null)}>
                Back
              </button>
            </div>
          ) : (
            <form className="stack" onSubmit={usePassword && !isTenant ? submitPassword : sendOtp} noValidate>
              <Field label="Mobile number" error={phoneError}>
                {(p) => (
                  <div className="phone-row">
                    <div className="phone-prefix" aria-hidden="true">+91</div>
                    <input
                      {...p}
                      className="input"
                      type="tel"
                      inputMode="numeric"
                      autoComplete="tel-national"
                      maxLength={10}
                      placeholder="98765 43210"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))}
                    />
                  </div>
                )}
              </Field>

              {usePassword ? (
                <Field label="Password">
                  {(p) => (
                    <div className="phone-row">
                      <input
                        {...p}
                        className="input"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => { setPassword(e.target.value); setNeedCode(false); setCode(''); }}
                      />
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        onClick={() => setShowPassword((v) => !v)}
                      >
                        <Icon name={showPassword ? 'eyeOff' : 'eye'} />
                      </button>
                    </div>
                  )}
                </Field>
              ) : null}

              {usePassword && needCode ? (
                <>
                  <Field label="Code from your authenticator app" autoComplete="one-time-code" autoCapitalize="characters" maxLength={12}
                    placeholder="123456 or a recovery code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
                  <label className="imp-check">
                    <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} />
                    <span>Trust this device for 30 days</span>
                  </label>
                  <p className="muted" style={{ fontSize: 14 }}>Lost your phone? Type one of your 8 recovery codes (like ABCD-1234) instead.</p>
                </>
              ) : null}

              <Button type="submit" block disabled={busy}>
                {busy ? 'Please wait' : usePassword ? 'Log in' : 'Send OTP'}
                {busy ? null : <Icon name="arrowRight" size={20} />}
              </Button>

              {!isTenant ? <div className="divider">or</div> : null}

              {!isTenant ? (
              <Button
                variant="ghost"
                block
                onClick={() => {
                  setUsePassword((v) => !v);
                  setNeedCode(false);
                  setCode('');
                  setError('');
                }}
              >
                <span style={{ color: 'var(--orange-600)', display: 'inline-flex' }}>
                  <Icon name="lock" size={20} />
                </span>
                {usePassword ? 'Use OTP instead' : 'Use password instead'}
              </Button>
              ) : null}
            </form>
          )}

          {!isTenant ? (
            <p className="muted" style={{ textAlign: 'center', marginTop: 12 }}>
              New host? <Link to="/register" style={{ fontWeight: 600 }}>Create your account</Link>
            </p>
          ) : null}

          {!isStandalone() ? (
            <div className="auth-pwa-pill">
              <span>📲 Install CrawlUP PWA for offline access</span>
              {canInstall ? (
                <button
                  type="button"
                  className="auth-pwa-btn"
                  onClick={promptInstall}
                >
                  Install App
                </button>
              ) : (
                <span style={{ fontWeight: 700, color: 'var(--blue-700)', whiteSpace: 'nowrap' }}>PWA Ready</span>
              )}
            </div>
          ) : null}
        </section>

        <div className="auth-foot">
          <div className="auth-support">
            <span>Need help?</span>
            <a href="https://wa.me/918985917989" target="_blank" rel="noopener noreferrer">
              WhatsApp +91 8985917989
            </a>
          </div>
          <div className="auth-legal">
            <a href="https://crawlup.in/privacy-policy">Privacy Policy</a>
            <a href="https://crawlup.in/terms">Terms of Service</a>
          </div>
          <p style={{ marginTop: '6px' }}>By continuing you agree to the Terms and Privacy Policy</p>
        </div>
      </div>
      <FloatingWhatsApp />
    </div>
  );
}
