import { useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { demoRequestSubmit } from '../lib/analytics.js';
import { friendlyError, postLead } from '../lib/leads.js';
import { Link } from '../lib/router.jsx';
import { APP_URL } from '../config.js';

// School OS does not exist yet. This page says so and keeps a waitlist, nothing more. The waitlist goes to the same leads endpoint with
// service "other", because that endpoint has no school_os value, and the message names the product.
export default function SchoolOsPage() {
  const [f, setF] = useState({ name: '', email: '', consent: false, website: '' });
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  async function submit(e) {
    e.preventDefault();
    setError('');
    if (f.name.trim().length < 2) return setError('Please enter your name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email.trim())) return setError('Please enter a valid email address.');
    if (!f.consent) return setError('Please tick the box so we may write to you.');
    setStatus('sending');
    try {
      await postLead({ name: f.name, email: f.email, message: 'School OS waitlist: please notify me when it is available.', service: 'other', website: f.website });
      demoRequestSubmit('school_os');
      setStatus('done');
    } catch (err) { setStatus('idle'); setError(friendlyError(err)); }
  }
  return (
    <section className="section" aria-labelledby="school-h">
      <div className="wrap narrow">
        <p className="eyebrow dark">Upcoming</p>
        <h1 id="school-h" className="plain-h1">School OS is coming later</h1>
        <p className="sub">School OS is a future CrawlUP product. It is not built yet, so there is nothing to try, no feature list and no launch date. If you want to hear from us when there is something real, leave your email.</p>
        {status === 'done' ? (
          <div className="done" role="status"><CheckCircle2 size={40} aria-hidden="true" /><h2>You are on the list</h2><p>We will write to {f.email.trim()} when there is news. That is the only thing we will use it for.</p></div>
        ) : (
          <form className="wait-form" onSubmit={submit} noValidate>
            <label className="fld">Your name<input value={f.name} onChange={set('name')} autoComplete="name" maxLength={100} /></label>
            <label className="fld">Email<input type="email" value={f.email} onChange={set('email')} autoComplete="email" maxLength={190} /></label>
            <div className="hp" aria-hidden="true"><label>Website<input tabIndex={-1} autoComplete="off" value={f.website} onChange={set('website')} /></label></div>
            <label className="consent"><input type="checkbox" checked={f.consent} onChange={set('consent')} /><span>I agree that CrawlUP may write to me about School OS. See the <Link to="/privacy-policy">Privacy Policy</Link>.</span></label>
            {error ? <p className="err" role="alert">{error}</p> : null}
            <button type="submit" className="btn primary lg" disabled={status === 'sending'}>{status === 'sending' ? 'Sending' : 'Notify me'}</button>
          </form>
        )}
        <p className="fine">Looking for something you can use today? See <Link to={`${APP_URL}/`}>Tenant OS</Link>.</p>
      </div>
    </section>
  );
}
