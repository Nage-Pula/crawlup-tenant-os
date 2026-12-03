import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { forgotReset, forgotStart } from '../api/auth.js';
import { PHONE_MESSAGE, normalizePhone, phoneHint } from '../lib/phone.js';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import AuthLayout from '../components/AuthLayout.jsx';

// Forgot password. If WhatsApp can reach the number, one code is sent there. If not, the code of the Google Authenticator app is the proof (nothing is
// sent). A person with an app can also choose the app at once. The code and the new password are sent together.
export default function ForgotPassword() {
  const navigate = useNavigate();
  const [phone, setPhone] = useState('');
  const [step, setStep] = useState(1);
  const [method, setMethod] = useState('whatsapp_otp');
  const [alt, setAlt] = useState(false);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const phoneError = phoneHint(phone);
  const viaApp = method === 'authenticator';

  async function start(e) {
    if (e) e.preventDefault();
    const normalized = normalizePhone(phone);
    if (!normalized) { setError(PHONE_MESSAGE); return; }
    setBusy(true); setError('');
    try {
      const res = await forgotStart(normalized);
      setMethod(res.method); setAlt(res.alternative === 'authenticator'); setStep(2); setCode('');
    } catch (err) {
      if (err.status === 429) setError('Too many codes were asked for. Please wait a few minutes and try again.');
      else if (err.body && err.body.code === 'no_recovery_method') setError('WhatsApp cannot reach this number and no authenticator app is set up. Please contact support.');
      else setError(err.message);
    } finally { setBusy(false); }
  }

  async function reset(e) {
    e.preventDefault();
    if (!code.trim()) { setError(viaApp ? 'Enter the code from your authenticator app, or a recovery code.' : 'Enter the code from WhatsApp.'); return; }
    if (password.length < 8) { setError('Choose a password of at least 8 characters.'); return; }
    if (password !== confirm) { setError('The two passwords are not the same.'); return; }
    setBusy(true); setError('');
    try {
      await forgotReset({ phone: normalizePhone(phone), code: code.trim(), password });
      navigate('/login-host', { replace: true, state: { notice: 'Your password is changed. Log in with the new password.' } });
    } catch (err) {
      if (err.status === 429) setError('Too many wrong codes. Please wait a few minutes and try again.');
      else if (err.status === 401) setError('That code is incorrect or has expired.');
      else setError(err.message);
    } finally { setBusy(false); }
  }

  return (
    <AuthLayout back={{ to: '/login-host', label: 'Back to log in' }} label="Forgot password">
      {step === 1 ? (
        <form className="stack" onSubmit={start} noValidate>
          <div className="card-title"><h1>Forgot password</h1><p>Enter the mobile number of your account.</p></div>
          {error ? <div className="inline-error" role="alert">{error}</div> : null}
          <Field label="Mobile number" error={phoneError}>
            {(p) => (
              <div className="phone-row">
                <div className="phone-prefix" aria-hidden="true">+91</div>
                <input {...p} className="input" type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={10} placeholder="98765 43210"
                  value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))} />
              </div>
            )}
          </Field>
          <Button type="submit" block disabled={busy || phone.length !== 10}>{busy ? 'Please wait' : 'Continue'}{busy ? null : <Icon name="arrowRight" size={20} />}</Button>
          <p className="muted" style={{ textAlign: 'center' }}><Link to="/login-host" className="tap-link link-pad">Back to log in</Link></p>
        </form>
      ) : (
        <form className="stack" onSubmit={reset} noValidate>
          <div className="card-title">
            <h1>{viaApp ? 'Use your authenticator app' : 'Check WhatsApp'}</h1>
            <p>{viaApp ? 'Open Google Authenticator and type the 6 digit code for CrawlUP. Nothing was sent.' : 'If this number has an account, a 6 digit code is on its way on WhatsApp.'}</p>
          </div>
          {error ? <div className="inline-error" role="alert">{error}</div> : null}
          <Field label={viaApp ? 'Code from your authenticator app' : 'Code from WhatsApp'} autoComplete="one-time-code" autoCapitalize="characters" maxLength={12}
            placeholder={viaApp ? '123456 or a recovery code' : '123456'} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} />
          <Field label="New password (8 or more characters)" type="password" autoComplete="new-password" maxLength={72} value={password} onChange={(e) => setPassword(e.target.value)} />
          <Field label="Confirm new password" type="password" autoComplete="new-password" maxLength={72} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          <Button type="submit" block disabled={busy || !code || password.length < 8 || password !== confirm}>{busy ? 'Please wait' : 'Change my password'}</Button>
          {!viaApp && alt ? <button type="button" className="link-btn" onClick={() => { setMethod('authenticator'); setError(''); setCode(''); }}>Use my authenticator app instead</button> : null}
          {!viaApp ? <button type="button" className="link-btn" disabled={busy} onClick={start}>Send a new code</button> : null}
          <button type="button" className="link-btn" onClick={() => { setStep(1); setError(''); }}>Use a different number</button>
        </form>
      )}
    </AuthLayout>
  );
}
