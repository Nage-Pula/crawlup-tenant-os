import { useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { SERVICES } from '../config.js';
import { demoRequestSubmit } from '../lib/analytics.js';
import { friendlyError, postLead } from '../lib/leads.js';
import { Link } from '../lib/router.jsx';

// The demo and project form, used in the drawer and on /contact. The hidden field "website" is the honeypot: people never see it, bots fill it.
export default function LeadForm({ initialService = 'rental_saas', idp = 'lf', onDone, onLinkClick }) {
  const [service, setService] = useState(initialService);
  const [f, setF] = useState({ name: '', email: '', phone: '', message: '', consent: false, website: '' });
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (f.name.trim().length < 2) return setError('Please enter your name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email.trim())) return setError('Please enter a valid email address.');
    if (f.message.trim().length < 5) return setError('Please tell us a little about what you need.');
    if (!f.consent) return setError('Please tick the box so we may reply to you.');
    setStatus('sending');
    try {
      await postLead({ ...f, service });
      demoRequestSubmit(SERVICES.find((s) => s.key === service).product);
      setStatus('done');
    } catch (err) {
      setStatus('idle');
      setError(friendlyError(err));
    }
  }

  if (status === 'done') {
    return (
      <div className="done" role="status">
        <CheckCircle2 size={40} aria-hidden="true" />
        <h3>Thank you, we have your message</h3>
        <p>We will reply to {f.email.trim()} soon.</p>
        {onDone ? <button type="button" className="btn primary" onClick={onDone}>Close</button> : null}
      </div>
    );
  }
  return (
    <form onSubmit={submit} noValidate>
      <fieldset className="pills">
        <legend>What do you need?</legend>
        {SERVICES.map((s) => (
          <label key={s.key} className={service === s.key ? 'pill on' : 'pill'}>
            <input type="radio" name={`${idp}-service`} value={s.key} checked={service === s.key} onChange={() => setService(s.key)} />
            <span>{s.label}</span>
          </label>
        ))}
      </fieldset>
      <label className="fld">Your name<input value={f.name} onChange={set('name')} autoComplete="name" maxLength={100} /></label>
      <label className="fld">Email<input type="email" value={f.email} onChange={set('email')} autoComplete="email" maxLength={190} /></label>
      <label className="fld">Phone, optional<input type="tel" value={f.phone} onChange={set('phone')} autoComplete="tel" maxLength={20} /></label>
      <label className="fld">Message<textarea rows="4" value={f.message} onChange={set('message')} maxLength={2000} /></label>
      <div className="hp" aria-hidden="true"><label>Website<input tabIndex={-1} autoComplete="off" value={f.website} onChange={set('website')} /></label></div>
      <label className="consent"><input type="checkbox" checked={f.consent} onChange={set('consent')} /><span>I agree that CrawlUP may use these details to reply to me. See the <Link to="/privacy-policy" onClick={onLinkClick}>Privacy Policy</Link>.</span></label>
      {error ? <p className="err" role="alert">{error}</p> : null}
      <button type="submit" className="btn primary block" disabled={status === 'sending'}>{status === 'sending' ? 'Sending' : 'Send'}</button>
    </form>
  );
}
