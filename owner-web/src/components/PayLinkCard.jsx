import { trackFeature } from '../lib/pxTracker.js';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createPayLink, getPayLink, revokePayLink } from '../api/payments.js';
import { whatsappUrl } from '../lib/receipt.js';
import { payLinkText } from '../lib/payLink.js';
import { formatIstDate } from '../lib/datetime.js';
import Card from './Card.jsx';
import Button from './Button.jsx';
import Icon from './Icon.jsx';

// "Payment link" of one open tenancy. One link works for every month: the tenant opens it, pays with any UPI app and sends the
// payment number. The full address is only known right after it is made (the server keeps just a hash), so it is shown once here.
export default function PayLinkCard({ tenant, tenancy, owedPaise }) {
  const queryClient = useQueryClient();
  const key = ['paylink', tenancy.public_id];
  const status = useQuery({ queryKey: key, queryFn: () => getPayLink(tenancy.public_id) });
  const [fresh, setFresh] = useState(null);
  const [confirm, setConfirm] = useState('');
  const [copied, setCopied] = useState('');
  const [error, setError] = useState('');

  const make = useMutation({
    mutationFn: () => createPayLink(tenancy.public_id),
    onSuccess: async (res) => {
      trackFeature('upi_qr_shared');
      setFresh(res.pay_link.url); setConfirm(''); setError(''); setCopied('');
      await queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (err) => { setConfirm(''); setError(err.message); },
  });
  const revoke = useMutation({
    mutationFn: () => revokePayLink(tenancy.public_id),
    onSuccess: async () => { setFresh(null); setConfirm(''); setError(''); setCopied(''); await queryClient.invalidateQueries({ queryKey: key }); },
    onError: (err) => { setConfirm(''); setError(err.message); },
  });

  const link = status.data ? status.data.pay_link : null;
  const active = Boolean(link) && !link.expired;
  const busy = make.isPending || revoke.isPending;
  const text = fresh ? payLinkText({ name: tenant.name, unit: tenancy.unit.label, amountPaise: owedPaise, url: fresh }) : '';

  async function copy() {
    try {
      await navigator.clipboard.writeText(fresh);
      setCopied('Link copied. Paste it anywhere.');
    } catch {
      setCopied('Copy was blocked by the browser. Select the link and copy it by hand.');
    }
  }

  return (
    <Card title="Payment link">
      <div className="stack">
        <p className="muted" style={{ fontSize: 14 }}>
          One link works for every month. Your tenant opens it, pays with any UPI app and sends you the 12 digit payment number.
          You check it in your bank and confirm it under Payments to verify.
        </p>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}

        {status.isError ? <div className="inline-error" role="alert">Could not read the link status. {status.error.message}</div> : null}

        {fresh ? (
          <div className="stack" aria-live="polite">
            <label className="group-label" htmlFor="pay-link-url">Link to send</label>
            <input id="pay-link-url" className="input pay-link-url" readOnly value={fresh} onFocus={(e) => e.target.select()} />
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <Button onClick={copy}><Icon name="check" size={18} />Copy link</Button>
              <a className="btn accent" href={whatsappUrl(tenant.phone, text)} target="_blank" rel="noopener noreferrer"><Icon name="send" size={18} />Share on WhatsApp</a>
            </div>
            {copied ? <p className="inline-info" role="status">{copied}</p> : null}
            <p className="muted" style={{ fontSize: 14 }}>This is the only time the full link is shown. Make a new one if you lose it.</p>
          </div>
        ) : active ? (
          <p className="muted">
            A link is active{link.expires_at ? `, good until ${formatIstDate(link.expires_at)}` : ''}.
            {link.last_used_at ? ` Last opened ${formatIstDate(link.last_used_at)}.` : ' Not opened yet.'}
            {' '}To share it again, make a new link.
          </p>
        ) : link && link.expired ? (
          <p className="muted">The last link has expired. Make a new one.</p>
        ) : status.isPending ? null : (
          <p className="muted">No link yet.</p>
        )}

        {confirm === 'replace' ? (
          <div className="stack">
            <p role="alert">The old link will stop working. Make a new one?</p>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <Button onClick={() => make.mutate()} disabled={busy}>{make.isPending ? 'Making' : 'Make new link'}</Button>
              <Button variant="ghost" onClick={() => setConfirm('')}>Cancel</Button>
            </div>
          </div>
        ) : confirm === 'revoke' ? (
          <div className="stack">
            <p role="alert">Your tenant will no longer be able to use the link. Revoke it?</p>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <Button variant="danger" onClick={() => revoke.mutate()} disabled={busy}>{revoke.isPending ? 'Revoking' : 'Revoke link'}</Button>
              <Button variant="ghost" onClick={() => setConfirm('')}>Cancel</Button>
            </div>
          </div>
        ) : (
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <Button onClick={() => (active || fresh ? setConfirm('replace') : make.mutate())} disabled={busy || status.isPending}>
              <Icon name="qr" size={18} />{active || fresh ? 'Make a new link' : make.isPending ? 'Making' : 'Make payment link'}
            </Button>
            {active || fresh ? <Button variant="ghost" onClick={() => setConfirm('revoke')} disabled={busy}>Revoke</Button> : null}
          </div>
        )}
      </div>
    </Card>
  );
}
