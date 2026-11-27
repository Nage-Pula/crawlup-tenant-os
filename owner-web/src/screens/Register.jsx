import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import QRCode from 'qrcode';
import { confirmAuthenticator, registerOwner } from '../api/auth.js';
import { useAuth } from '../state/AuthContext.jsx';
import { PHONE_MESSAGE, normalizePhone, phoneHint } from '../lib/phone.js';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import CrawlupLogo from '../components/CrawlupLogo.jsx';
import BackupCodesModal from '../components/BackupCodesModal.jsx';

const EMPTY = { name: '', business_name: '', phone: '', email: '', city: '', expected_properties: '1', accept_terms: false, password: '', confirm: '' };

// Step 1: the host fills the form. Step 2: scan the QR with an authenticator app and type the first code. That code is also the sign in.
export default function Register() {
  const { token, status, signIn } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState(EMPTY);
  const [setup, setSetup] = useState(null);
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  // The sign in answer is held until the person has saved the recovery codes: signing in first would leave this page.
  const [finished, setFinished] = useState(null);

  useEffect(() => {
    if (!setup) return undefined;
    let live = true;
    QRCode.toDataURL(setup.otpauth_uri, { width: 220, margin: 1 }).then((url) => { if (live) setQr(url); }).catch(() => { if (live) setQr(''); });
    return () => { live = false; };
  }, [setup]);

  if (token && status === 'authenticated' && !finished) return <Navigate to="/home" replace />;

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const phoneError = phoneHint(form.phone);

  async function submitForm(e) {
    e.preventDefault();
    const phone = normalizePhone(form.phone);
    if (!phone) { setError(PHONE_MESSAGE); return; }
    if (form.password.length < 8) { setError('Choose a password of at least 8 characters.'); return; }
    if (form.password !== form.confirm) { setError('The two passwords are not the same.'); return; }
    setBusy(true); setError('');
    try {
      const res = await registerOwner({
        password: form.password,
        name: form.name, business_name: form.business_name, phone, email: form.email, city: form.city,
        expected_properties: Number(form.expected_properties), accept_terms: form.accept_terms,
      });
      setSetup(res);
    } catch (err) {
      if (err.status === 409) setError('This mobile number is already registered. Please log in instead.');
      else if (err.status === 429) setError('Too many attempts. Please wait a few minutes and try again.');
      else setError(err.message);
    } finally { setBusy(false); }
  }

  async function submitCode(e) {
    e.preventDefault();
    if (code.length !== 6) { setError('Enter the 6 digit code from the app.'); return; }
    setBusy(true); setError('');
    try {
      const res = await confirmAuthenticator({ setup_token: setup.setup_token, code });
      if (Array.isArray(res.backup_codes) && res.backup_codes.length > 0) setFinished(res);
      else { signIn(res); navigate('/home', { replace: true }); }
    } catch (err) {
      if (err.status === 401 && /expired/.test(err.message)) { setSetup(null); setCode(''); setError('The setup expired. Please fill the form again.'); }
      else if (err.status === 429) setError('Too many wrong codes. Please wait a few minutes and try again.');
      else setError(err.status === 401 ? 'That code is not right. Check the app and try the new code.' : err.message);
    } finally { setBusy(false); }
  }

  return (
    <div className="app-column auth-split">
      {finished ? (
        <BackupCodesModal
          codes={finished.backup_codes}
          doneLabel="Open my account"
          onDone={() => { signIn(finished); navigate('/home', { replace: true }); }}
        />
      ) : null}
      <div className="auth-page">
        <header className="auth-hero left">
          <div className="top-row">
            <Link to="/login-host" className="icon-btn glass" aria-label="Back to log in"><Icon name="chevronLeft" /></Link>
            <div className="logo-box logo-svg"><CrawlupLogo variant="tenant" height={40} /></div>
          </div>
          <div className="hero-mobile">
            <h1>{setup ? 'Secure your account' : 'Create your account'}</h1>
            <p style={{ marginTop: 6 }}>{setup ? 'Scan the QR code with an authenticator app' : 'Start your free 30 day trial'}</p>
          </div>
          <div className="brand-copy">
            <h2>PG and rental management</h2>
            <p>Rooms, beds, tenants and rent in one place, built for hosts &amp; owners in India.</p>
          </div>
        </header>

        <section className="auth-card glass-auth-card" aria-label="Create your account">
          {!setup ? (
            <form className="stack" onSubmit={submitForm} noValidate>
              <div className="card-title"><h1>Create your account</h1><p>Tell us about you and your property business.</p></div>
              {error ? <div className="inline-error" role="alert">{error}</div> : null}
              <Field label="Your name" autoComplete="name" maxLength={100} value={form.name} onChange={set('name')} />
              <Field label="PG / property business name" maxLength={150} value={form.business_name} onChange={set('business_name')} />
              <Field label="Mobile number" error={phoneError}>
                {(p) => (
                  <div className="phone-row">
                    <div className="phone-prefix" aria-hidden="true">+91</div>
                    <input {...p} className="input" type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={10} placeholder="98765 43210"
                      value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value.replace(/\D/g, '') })} />
                  </div>
                )}
              </Field>
              <Field label="Email" type="email" autoComplete="email" maxLength={190} value={form.email} onChange={set('email')} />
              <Field label="City" autoComplete="address-level2" maxLength={100} value={form.city} onChange={set('city')} />
              <Field label="How many properties do you run?" inputMode="numeric" maxLength={5} value={form.expected_properties}
                onChange={(e) => setForm({ ...form, expected_properties: e.target.value.replace(/\D/g, '') })} />
              <Field label="Password (8 or more characters)" type="password" autoComplete="new-password" maxLength={72} value={form.password} onChange={set('password')} />
              <Field label="Confirm password" type="password" autoComplete="new-password" maxLength={72} value={form.confirm} onChange={set('confirm')} />
              <label className="imp-check">
                <input type="checkbox" checked={form.accept_terms} onChange={(e) => setForm({ ...form, accept_terms: e.target.checked })} />
                <span>I agree to the <a href="https://crawlup.in/terms" target="_blank" rel="noopener noreferrer">Terms</a> and <a href="https://crawlup.in/privacy-policy" target="_blank" rel="noopener noreferrer">Privacy Policy</a></span>
              </label>
              <Button type="submit" block disabled={busy || !form.accept_terms || !form.name || !form.business_name || !form.email || !form.city || form.phone.length !== 10 || form.password.length < 8 || form.password !== form.confirm}>
                {busy ? 'Please wait' : 'Continue'}{busy ? null : <Icon name="arrowRight" size={20} />}
              </Button>
              <p className="muted" style={{ textAlign: 'center' }}>Already registered? <Link to="/login-host" style={{ fontWeight: 600 }}>Log in</Link></p>
            </form>
          ) : (
            <form className="stack" onSubmit={submitCode} noValidate>
              <div className="card-title"><h1>Scan to secure your account</h1><p>This app makes your log in code. Nothing is sent by SMS.</p></div>
              {error ? <div className="inline-error" role="alert">{error}</div> : null}
              <ol className="muted" style={{ paddingLeft: 18, margin: 0, fontSize: 14, display: 'grid', gap: 4 }}>
                <li>Install Google Authenticator, Microsoft Authenticator or Authy.</li>
                <li>Add an account and scan this QR code.</li>
                <li>Type the 6 digit code the app shows.</li>
              </ol>
              <div style={{ display: 'grid', placeItems: 'center' }}>
                {qr ? <img src={qr} width={220} height={220} alt="Authenticator QR code" style={{ background: '#fff', borderRadius: 12, padding: 6 }} /> : <p className="muted">Making the QR code</p>}
              </div>
              <button type="button" className="link-btn" onClick={() => setShowSecret((v) => !v)}>{showSecret ? 'Hide the key' : "Can't scan? Enter the key by hand"}</button>
              {showSecret ? <code className="wrap-any" style={{ textAlign: 'center', letterSpacing: 2 }}>{setup.secret}</code> : null}
              <Field label="6 digit code from the app" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
              <Button type="submit" block disabled={busy || code.length !== 6}>{busy ? 'Verifying' : 'Verify and open my account'}</Button>
              <p className="muted" style={{ fontSize: 14 }}>Keep the app. You will need it each time you log in. If you lose your phone, contact support.</p>
            </form>
          )}
        </section>
      </div>
    </div>
  );
}
