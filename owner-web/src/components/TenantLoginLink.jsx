import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getAppAccess, regenerateAppPassword, sendLoginLink } from '../api/requests.js';
import Icon from './Icon.jsx';
import Button from './Button.jsx';
import SharedPassword from './SharedPassword.jsx';
import { Dialog } from './Dialog.jsx';

// The "Login link" tile on the tenant screen, next to Call and Remind. With WhatsApp on it sends the link to the tenant. Without it, it falls back
// to sharing the link and a fresh password through WhatsApp or copy, with a note that automatic sending starts once WhatsApp is enabled.
export default function TenantLoginLink({ tenant }) {
  const qc = useQueryClient();
  const key = ['tenant-app', tenant.public_id];
  const query = useQuery({ queryKey: key, queryFn: () => getAppAccess(tenant.public_id) });
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState(null);
  const [fresh, setFresh] = useState(null);
  const [error, setError] = useState('');
  const [confirmNew, setConfirmNew] = useState(false);
  const access = query.data ? query.data.tenant_app : null;
  const on = Boolean(access) && access.can_sign_in;
  const wa = Boolean(access) && access.whatsapp.configured;

  const send = useMutation({ mutationFn: () => sendLoginLink(tenant.public_id), onSuccess: (r) => { setResult(r); setError(''); qc.setQueryData(key, { tenant_app: r.tenant_app }); }, onError: (e) => setError(e.message) });
  const regen = useMutation({ mutationFn: () => regenerateAppPassword(tenant.public_id), onSuccess: (r) => { setFresh(r); setConfirmNew(false); setError(''); qc.setQueryData(key, { tenant_app: r.tenant_app }); }, onError: (e) => { setConfirmNew(false); setError(e.message); } });

  function close() { setOpen(false); setResult(null); setFresh(null); setError(''); setConfirmNew(false); }

  if (!on) {
    return <span className="quick is-off" title="Switch the renter app on for this tenant first"><Icon name="send" /><span>Login link</span></span>;
  }
  return (
    <>
      <button type="button" className="quick" onClick={() => setOpen(true)}><Icon name="send" /><span>Login link</span></button>
      {open ? (
        <Dialog title="Send WhatsApp login link" onClose={close} busy={send.isPending || regen.isPending}>
          <div className="stack dlg-body">
            {error ? <div className="inline-error" role="alert">{error}</div> : null}
            {wa ? (
              <>
                <p className="wrap-any">Sends {tenant.name} a WhatsApp message with the link to open the renter app and sign in. The message has no password: share that yourself (New password below).</p>
                {result ? <p className={result.sent ? 'saved-note' : 'inline-info'} role="status">{result.message}</p> : null}
                <Button block disabled={send.isPending || (result && result.sent)} onClick={() => send.mutate()}>{send.isPending ? 'Sending' : result && result.sent ? 'Sent' : 'Send on WhatsApp'}</Button>
              </>
            ) : (
              <p className="inline-info" role="status">Automatic WhatsApp send starts once WhatsApp is enabled. For now, share the login link and a password yourself.</p>
            )}
            {fresh ? (
              <SharedPassword phone={tenant.phone} password={fresh.credentials.password} text={fresh.invite.text} />
            ) : confirmNew ? (
              <div className="stack">
                <p role="alert">This makes a new password. The old one stops working. Continue?</p>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <Button disabled={regen.isPending} onClick={() => regen.mutate()}>{regen.isPending ? 'Making' : 'Make new password'}</Button>
                  <Button variant="ghost" onClick={() => setConfirmNew(false)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <Button block variant="ghost" onClick={() => setConfirmNew(true)}>{wa ? 'New password to share' : 'Share link and password'}</Button>
            )}
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
