import { useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { requestOtp, sendWhatsappOtp, verifyOtp, verifyWhatsappOtp } from '../api/auth.js';
import { useAuth } from '../state/AuthContext.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import CrawlupLogo from '../components/CrawlupLogo.jsx';
import FloatingWhatsApp from '../components/FloatingWhatsApp.jsx';
import { cleanReturn } from '../lib/returnTo.js';

const LENGTH = 6;
const RESEND_SECONDS = 60;
const WA_RESEND_SECONDS = 45;

function maskPhone(phone) {
  return phone.length > 4 ? `${phone.slice(0, -4).replace(/\d/g, 'x')}${phone.slice(-4)}` : phone;
}

export default function Otp() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const phone = location.state && location.state.phone;
  const from = cleanReturn(location.state && location.state.from);
  const backToLogin = () => navigate('/login-host', { state: { from } });
  const methods = (location.state && location.state.methods) || [];
  const waOffered = methods.includes('whatsapp_otp');
  // WhatsApp is the default when the account chose it; the pill switches to the authenticator app (or a recovery code) and back.
  const [method, setMethod] = useState(waOffered ? 'whatsapp' : (location.state && location.state.method) || 'sms');
  const app = method === 'authenticator';
  const wa = method === 'whatsapp';
  const showPills = waOffered && methods.includes('totp');
  const sentOnce = useRef(false);
  const [devCode, setDevCode] = useState((location.state && location.state.devCode) || null);
  const [digits, setDigits] = useState(Array(LENGTH).fill(''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [seconds, setSeconds] = useState(waOffered ? WA_RESEND_SECONDS : RESEND_SECONDS);
  const [accounts, setAccounts] = useState(null);
  // App mode only: tick to trust this browser for 30 days, or switch to typing one of the 8 recovery codes.
  const [trust, setTrust] = useState(false);
  const [useBackup, setUseBackup] = useState(false);
  const [backupCode, setBackupCode] = useState('');
  const refs = useRef([]);

  useEffect(() => {
    if (seconds <= 0) return undefined;
    const t = setTimeout(() => setSeconds((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [seconds]);

  // Opens on WhatsApp: send the first code once (the guard keeps React's double effect from sending two).
  useEffect(() => {
    if (phone && wa && !sentOnce.current) { sentOnce.current = true; sendWa(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!phone) return <Navigate to="/login-host" replace />;

  async function sendWa() {
    setError('');
    try {
      const res = await sendWhatsappOtp(phone);
      setDevCode(res.devCode || null);
      setDigits(Array(LENGTH).fill(''));
      setSeconds(res.resendAfterSeconds || WA_RESEND_SECONDS);
      refs.current[0]?.focus();
    } catch (err) {
      if (err.status === 429) setError('Too many WhatsApp codes requested. Please wait about 15 minutes, or use your authenticator app.');
      else if (err.status === 502) setError('We could not send the WhatsApp code. Try again, or use your authenticator app.');
      else setError(err.message);
    }
  }

  function switchTo(next) {
    if (next === method) return;
    setMethod(next);
    setError('');
    setDevCode(null);
    setDigits(Array(LENGTH).fill(''));
    setUseBackup(false);
    if (next === 'whatsapp' && !sentOnce.current) { sentOnce.current = true; sendWa(); }
  }

  function setAt(index, value) {
    setDigits((prev) => {
      const next = [...prev];
      next[index] = value;
      return next;
    });
  }

  function onChange(index, raw) {
    const cleaned = raw.replace(/\D/g, '');
    if (!cleaned) {
      setAt(index, '');
      return;
    }
    if (cleaned.length > 1) {
      fillFrom(index, cleaned);
      return;
    }
    setAt(index, cleaned);
    if (index < LENGTH - 1) refs.current[index + 1]?.focus();
  }

  function fillFrom(index, text) {
    const chars = text.replace(/\D/g, '').slice(0, LENGTH - index).split('');
    setDigits((prev) => {
      const next = [...prev];
      chars.forEach((c, i) => {
        next[index + i] = c;
      });
      return next;
    });
    refs.current[Math.min(index + chars.length, LENGTH - 1)]?.focus();
  }

  function onKeyDown(index, e) {
    if (e.key === 'Backspace' && !digits[index] && index > 0) {
      refs.current[index - 1]?.focus();
      setAt(index - 1, '');
    }
  }

  function onPaste(index, e) {
    const text = e.clipboardData.getData('text');
    if (/\d/.test(text)) {
      e.preventDefault();
      fillFrom(index, text);
    }
  }

  async function submit(e, ownerAccountPublicId) {
    if (e) e.preventDefault();
    const backupMode = app && useBackup;
    const code = backupMode ? backupCode.trim() : digits.join('');
    if (backupMode ? code.replace(/[\s-]/g, '').length !== 8 : code.length !== LENGTH) {
      setError(backupMode ? 'Enter the 8 character recovery code, like ABCD-1234.' : 'Enter the 6 digit code.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = wa
        ? await verifyWhatsappOtp({ phone, code, ownerAccountPublicId, trustDevice: trust })
        : await verifyOtp({ phone, code, ownerAccountPublicId, trustDevice: app && trust });
      signIn(res);
      navigate(from || '/home', { replace: true });
    } catch (err) {
      if (err.status === 409 && err.body && Array.isArray(err.body.accounts)) {
        setAccounts(err.body.accounts);
      } else if (err.status === 401 && err.message === 'no account for this phone') {
        setAccounts(null);
        setError('No account found for this number. Ask your admin to add you.');
      } else if (err.status === 401) {
        setAccounts(null);
        setError('That code is incorrect or has expired. Check it and try again.');
      } else if (err.status === 429) {
        setError('Too many attempts. Please wait a few minutes and try again.');
      } else {
        setError(err.message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    if (wa) { await sendWa(); return; }
    setError('');
    try {
      const res = await requestOtp(phone);
      setDevCode(res.devCode || null);
      setMethod(res.method || 'sms');
      setDigits(Array(LENGTH).fill(''));
      setSeconds(RESEND_SECONDS);
      refs.current[0]?.focus();
    } catch (err) {
      if (err.status === 429) setError('Too many OTP requests. Please wait and try again.');
      else setError(err.message);
    }
  }

  return (
    <div className="app-column auth-split">
      <div className="auth-page">
      <header className="auth-hero left" data-overlap-ok="the card below is meant to tuck under the rounded hero; the guard still checks the hero content against it">
        <div className="top-row">
          <button type="button" className="icon-btn glass" aria-label="Back" onClick={backToLogin}>
            <Icon name="chevronLeft" />
          </button>
          <div className="logo-box logo-svg">
            <CrawlupLogo variant="tenant" height={40} />
          </div>
        </div>
        <div className="hero-mobile">
          <h1>{app ? 'Enter your app code' : wa ? 'Check WhatsApp' : 'Verify your number'}</h1>
          <p style={{ marginTop: 6 }}>{app ? 'Open your authenticator app and enter the 6 digit code for CrawlUP' : wa ? `Enter the 6 digit code sent to your WhatsApp +91 ${maskPhone(phone.replace(/^\+91/, ''))}` : `Enter the 6 digit code sent to +91 ${maskPhone(phone.replace(/^\+91/, ''))}`}</p>
        </div>
        <div className="brand-copy">
          <h2>PG and rental management</h2>
          <p>Rooms, beds, tenants and rent in one place, built for hosts &amp; owners in India.</p>
        </div>
        <div className="auth-float-widgets auth-animate-in" aria-hidden="true">
          <div className="auth-widget w-green"><span className="widget-dot green" /><span>Live Occupancy Pulse • Real-time bed &amp; flat status</span></div>
          <div className="auth-widget w-blue"><span className="widget-dot blue" /><span>Instant UPI Verification • 12-Digit AI OCR</span></div>
          <div className="auth-widget w-orange"><span className="widget-dot orange" /><span>WhatsApp Automation • Zero Tenant App Needed</span></div>
        </div>
      </header>

      <form className="auth-card glass-auth-card" onSubmit={submit} noValidate>
        {accounts ? (
          <div className="stack">
            <h1 style={{ fontSize: 22 }}>Choose an account</h1>
            <p className="muted">This phone number belongs to more than one account. Pick the one to open.</p>
            {error ? <div className="inline-error" role="alert">{error}</div> : null}
            {accounts.map((a) => (
              <Button
                key={a.public_id}
                type="button"
                variant="ghost"
                block
                disabled={busy}
                onClick={() => submit(null, a.public_id)}
              >
                {a.name}{a.role ? ` (${a.role})` : ''}
              </Button>
            ))}
            <button type="button" className="link-btn" onClick={() => { setAccounts(null); setError(''); }}>
              Back
            </button>
          </div>
        ) : (
        <>
        <div className="card-title">
          <button type="button" className="icon-btn" aria-label="Back" onClick={backToLogin}>
            <Icon name="chevronLeft" />
          </button>
          <h1>{app ? 'Enter your app code' : wa ? 'Check WhatsApp' : 'Verify your number'}</h1>
          <p>{app ? 'Open your authenticator app (Google Authenticator, Authy) and enter the 6 digit code shown for CrawlUP.' : wa ? `Enter the 6 digit code we sent to your WhatsApp +91 ${maskPhone(phone.replace(/^\+91/, ''))}` : `Enter the 6 digit code sent to +91 ${maskPhone(phone.replace(/^\+91/, ''))}`}</p>
        </div>
        {showPills ? (
          <div className="method-pills" role="tablist" aria-label="Verification method">
            <button type="button" role="tab" aria-selected={wa} className={wa ? 'on' : ''} onClick={() => switchTo('whatsapp')}>WhatsApp OTP</button>
            <button type="button" role="tab" aria-selected={app} className={app ? 'on' : ''} onClick={() => switchTo('authenticator')}>Authenticator App (TOTP)</button>
          </div>
        ) : null}
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {devCode ? <div className="dev-chip">Dev code: {devCode}</div> : null}

        {app && useBackup ? (
          <Field
            label="Recovery code"
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            maxLength={12}
            placeholder="ABCD-1234"
            value={backupCode}
            onChange={(e) => setBackupCode(e.target.value.toUpperCase())}
          />
        ) : (
        <div className="otp-boxes" role="group" aria-label="One time password">
          {digits.map((d, i) => (
            <input
              key={i}
              ref={(el) => {
                refs.current[i] = el;
              }}
              className="otp-box"
              type="text"
              inputMode="numeric"
              autoComplete={i === 0 ? 'one-time-code' : 'off'}
              aria-label={`Digit ${i + 1}`}
              value={d}
              onChange={(e) => onChange(i, e.target.value)}
              onKeyDown={(e) => onKeyDown(i, e)}
              onPaste={(e) => onPaste(i, e)}
              onFocus={(e) => e.target.select()}
            />
          ))}
        </div>
        )}

        {app || wa ? (
          <label className="imp-check">
            <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} />
            <span>Trust this device for 30 days</span>
          </label>
        ) : null}
        {app ? (
          <p className="muted" style={{ fontSize: 14 }}>
            {useBackup ? 'Each recovery code works once.' : 'The code changes every 30 seconds.'}{' '}
            <button type="button" className="link-btn" style={{ padding: 0 }} onClick={() => { setUseBackup((v) => !v); setError(''); }}>
              {useBackup ? 'Use the app code instead' : 'Lost access to your authenticator? Use a backup recovery code'}
            </button>
          </p>
        ) : (
          <div className="otp-meta">
            <span>Did not get the code?</span>
            <button type="button" className="link-btn" style={{ padding: 0 }} disabled={seconds > 0} onClick={resend}>
              {seconds > 0 ? `Resend in ${seconds}s` : wa ? 'Resend WhatsApp OTP' : 'Resend code'}
            </button>
          </div>
        )}

        <Button type="submit" block disabled={busy}>
          {busy ? 'Verifying' : 'Verify and continue'}
          {busy ? null : <Icon name="arrowRight" size={20} />}
        </Button>

        <button type="button" className="link-btn warm" onClick={backToLogin}>
          Change mobile number
        </button>
        </>
        )}
      </form>
      <div className="auth-foot">
        <div className="auth-support">
          <span>Need help?</span>
          <a href="https://wa.me/918985917989" target="_blank" rel="noopener noreferrer">WhatsApp +91 8985917989</a>
        </div>
        <div className="auth-legal">
          <a href="https://crawlup.in/privacy-policy">Privacy Policy</a>
          <a href="https://crawlup.in/terms">Terms of Service</a>
        </div>
      </div>
      </div>
      <FloatingWhatsApp />
    </div>
  );
}
