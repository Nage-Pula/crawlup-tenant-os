import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { enableAppAccess, sendLoginLink } from '../api/requests.js';
import { formatIstDay, formatIstTime } from '../lib/datetime.js';
import { whatsappUrl } from '../lib/receipt.js';
import { TENANT_LOGIN_URL } from '../tenantos/config.js';
import Button from './Button.jsx';
import { Dialog } from './Dialog.jsx';
import SharedPassword from './SharedPassword.jsx';
import WhatsAppIcon from './WhatsAppIcon.jsx';

// "Login Link" on the Tenants list (owner only, active tenants). One press sends the renter app link to the tenant's WhatsApp from the CrawlUP number.
// A tenant whose app is already on gets it at once. A tenant whose app is off first gets a short question: switching it on makes a password
// (shown once, in this window) and then the link goes out. The time of the last send comes from the server and stays after a refresh.
export default function LoginLinkButton({ tenant }) {
  const qc = useQueryClient();
  const [phase, setPhase] = useState('idle'); // idle | sending | sent | failed
  const [note, setNote] = useState('');
  const [stamp, setStamp] = useState(null);
  const [ask, setAsk] = useState(false);
  const [fresh, setFresh] = useState(null);
  const [pwSent, setPwSent] = useState(false);
  const on = tenant.app_access === 'invited' || tenant.app_access === 'active';
  const last = stamp || tenant.login_link_sent_at;

  async function send(initialPassword) {
    setPhase('sending'); setNote('');
    try {
      const r = await sendLoginLink(tenant.public_id, initialPassword);
      setPhase(r.sent ? 'sent' : 'failed');
      setPwSent(Boolean(r.password_sent));
      if (r.sent) { setStamp(r.tenant_app.login_link_sent_at); qc.invalidateQueries({ queryKey: ['tenants'] }); }
      else setNote(r.message || 'Could not send. Try again.');
      return r;
    } catch (e) {
      setPhase('failed'); setNote(e.message || 'Could not send. Try again.');
      return null;
    }
  }

  async function enableAndSend() {
    setPhase('sending'); setNote('');
    try {
      const made = await enableAppAccess(tenant.public_id, {});
      if (made.credentials) setFresh(made);
      else setAsk(false);
      qc.invalidateQueries({ queryKey: ['tenants'] });
      // First activation: the starting password rides in the same WhatsApp message as the link (only when this call just made it).
      await send(made.credentials ? made.credentials.password : undefined);
    } catch (e) {
      setPhase('failed'); setNote(e.message || 'Could not switch the app on.');
      setAsk(false);
    }
  }

  function press(e) {
    e.preventDefault(); e.stopPropagation();
    if (on) send(); else setAsk(true);
  }

  const label = phase === 'sending' ? 'Sending' : phase === 'sent' ? '✓ Sent' : 'Login Link';
  return (
    <span className="ll-wrap">
      <button type="button" className={`ll-btn${phase === 'sent' ? ' sent' : ''}`} onClick={press} disabled={phase === 'sending'}
        title={on ? 'Send the renter app login link on WhatsApp' : 'Switch on the renter app and send the login link'} aria-label={`Send ${tenant.name} the login link on WhatsApp`}>
        <WhatsAppIcon size={13} /><span>{label}</span>
      </button>
      {last ? <span className="ll-note" role="status">Sent {formatIstDay(last)} {formatIstTime(last)}</span> : null}
      {phase === 'failed' && note ? <span className="ll-note err" role="alert">{note}</span> : null}
      {phase === 'failed' && !ask ? (
        <a className="ll-note" target="_blank" rel="noopener noreferrer" href={whatsappUrl(tenant.phone, `Hi ${String(tenant.name || '').split(' ')[0]}, join the CrawlUP Tenant App with your mobile number: ${window.location.origin}${TENANT_LOGIN_URL}?phone=${String(tenant.phone || '').replace(/\D/g, '').slice(-10)}`)}>Share from my WhatsApp</a>
      ) : null}
      {ask ? (
        <Dialog title="Send the login link" onClose={() => { setAsk(false); setFresh(null); }} busy={phase === 'sending'}>
          <div className="stack dlg-body">
            {fresh ? (
              <>
                <p className={phase === 'sent' ? 'saved-note' : 'inline-info'} role="status">{phase === 'sent' ? (pwSent ? `The link and starting password were sent to ${tenant.name} on WhatsApp.` : `The link was sent to ${tenant.name} on WhatsApp. Share the password below with them.`) : note || 'The app is on. Sending the link.'}</p>
                <SharedPassword phone={tenant.phone} password={fresh.credentials.password} text={fresh.invite.text} />
                <Button block variant="ghost" onClick={() => { setAsk(false); setFresh(null); }}>Done</Button>
              </>
            ) : (
              <>
                <p className="wrap-any">The renter app is off for {tenant.name}. Switch it on and send the login link on WhatsApp? A starting password is made for them, sent in the same WhatsApp message with a reminder to change it, and shown here once.</p>
                <Button block disabled={phase === 'sending'} onClick={enableAndSend}>{phase === 'sending' ? 'Please wait' : 'Switch on and send'}</Button>
                <Button block variant="ghost" disabled={phase === 'sending'} onClick={() => setAsk(false)}>Cancel</Button>
              </>
            )}
          </div>
        </Dialog>
      ) : null}
    </span>
  );
}
