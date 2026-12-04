import { trackFeature } from '../lib/pxTracker.js';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createPayLink, getPayLink, revokePayLink, sendPayRequest } from '../api/payments.js';
import { whatsappUrl } from '../lib/receipt.js';
import { payLinkText } from '../lib/payLink.js';
import { formatIstDate } from '../lib/datetime.js';
import { formatPaise, parseRupees, paiseToInput } from '../lib/money.js';
import Field from './Field.jsx';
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
  // The amount the link asks for. Prefilled with the current due, the owner may change it before making the link. Empty means: show whatever is due.
  const [amount, setAmount] = useState(() => (owedPaise > 0 ? paiseToInput(owedPaise) : ''));
  const [amountError, setAmountError] = useState('');
  const [chosen, setChosen] = useState(null);

  const make = useMutation({
    mutationFn: (paise) => createPayLink(tenancy.public_id, paise),
    onSuccess: async (res) => {
      trackFeature('upi_qr_shared');
      setChosen(res.pay_link.amount_paise || null);
      setFresh(res.pay_link.url); setConfirm(''); setError(''); setCopied('');
      await queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (err) => { setConfirm(''); setError(err.message); },
  });
  // Goes out from the official CrawlUP Tenant Services number: bill details and a Please Pay button, never the UPI id. The tenant's tap brings the UPI id and QR.
  const [sendNote, setSendNote] = useState(null); // { ok, text }
  const sendReq = useMutation({
    mutationFn: (paise) => sendPayRequest(tenancy.public_id, paise),
    onSuccess: (res) => { if (res.sent) trackFeature('pay_request_sent'); setSendNote({ ok: Boolean(res.sent), text: res.sent ? `Sent to ${tenant.name} on WhatsApp. The UPI id goes out when they tap Please Pay.` : (res.message || 'It could not be sent.') }); },
    onError: (err) => setSendNote({ ok: false, text: err.message }),
  });
  const revoke = useMutation({
    mutationFn: () => revokePayLink(tenancy.public_id),
    onSuccess: async () => { setFresh(null); setConfirm(''); setError(''); setCopied(''); await queryClient.invalidateQueries({ queryKey: key }); },
    onError: (err) => { setConfirm(''); setError(err.message); },
  });

  const link = status.data ? status.data.pay_link : null;
  const active = Boolean(link) && !link.expired;
  const busy = make.isPending || revoke.isPending || sendReq.isPending;
  const text = fresh ? payLinkText({ name: tenant.name, unit: tenancy.unit.label, amountPaise: chosen || owedPaise, url: fresh }) : '';

  // Returns { paise } (or { paise: null } when left empty) or { error }.
  function readAmount() {
    if (amount.trim() === '') return { paise: null };
    return parseRupees(amount, { label: 'amount' });
  }
  // Much higher or lower than the due: more than 1.5 times, or less than half. Integer math only.
  function unusual(paise) {
    return owedPaise > 0 && paise !== null && (paise * 2 > owedPaise * 3 || paise * 2 < owedPaise);
  }
  function go(replacing) {
    const r = readAmount();
    if (r.error) { setAmountError(r.error); return; }
    setAmountError('');
    if (replacing) { setConfirm('replace'); return; }
    if (unusual(r.paise)) { setConfirm('amount'); return; }
    make.mutate(r.paise);
  }
  function confirmMake() {
    const r = readAmount();
    if (r.error) { setConfirm(''); setAmountError(r.error); return; }
    make.mutate(r.paise);
  }

  function sendNow() {
    const r = readAmount();
    if (r.error) { setAmountError(r.error); return; }
    setAmountError(''); setSendNote(null);
    sendReq.mutate(r.paise);
  }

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
          Send on WhatsApp sends the bill details from the CrawlUP Tenant Services number with a Please Pay button. Your UPI id is shared only when the tenant taps it.
          They pay with any UPI app and send the payment screenshot or 12 digit number. You confirm it under Payments to verify.
        </p>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {sendNote ? <div className={sendNote.ok ? 'inline-info' : 'inline-error'} role="status">{sendNote.text}</div> : null}

        {status.isError ? <div className="inline-error" role="alert">Could not read the link status. {status.error.message}</div> : null}

        {fresh ? (
          <div className="stack" aria-live="polite">
            <label className="group-label" htmlFor="pay-link-url">Link to send</label>
            <input id="pay-link-url" className="input pay-link-url" readOnly value={fresh} onFocus={(e) => e.target.select()} />
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <Button onClick={copy}><Icon name="check" size={18} />Copy link</Button>
              <Button variant="accent" onClick={sendNow} disabled={busy}><Icon name="send" size={18} />{sendReq.isPending ? 'Sending' : 'Send on WhatsApp'}</Button>
            </div>
            {copied ? <p className="inline-info" role="status">{copied}</p> : null}
            {sendNote && !sendNote.ok ? <p className="muted" style={{ fontSize: 14 }}>You can still share it from your own WhatsApp: <a href={whatsappUrl(tenant.phone, text)} target="_blank" rel="noopener noreferrer">open WhatsApp</a>.</p> : null}
            <p className="muted" style={{ fontSize: 14 }}>This is the only time the full link is shown. Make a new one if you lose it.</p>
          </div>
        ) : active ? (
          <p className="muted">
            A link is active{link.amount_paise ? ` for ${formatPaise(link.amount_paise)}` : ''}{link.expires_at ? `, good until ${formatIstDate(link.expires_at)}` : ''}.
            {link.last_used_at ? ` Last opened ${formatIstDate(link.last_used_at)}.` : ' Not opened yet.'}
            {' '}To share it again, make a new link.
          </p>
        ) : link && link.expired ? (
          <p className="muted">The last link has expired. Make a new one.</p>
        ) : status.isPending ? null : (
          <p className="muted">No link yet.</p>
        )}

        {confirm === 'replace' || confirm === 'amount' ? (
          <div className="stack">
            {confirm === 'replace' ? <p role="alert">The old link will stop working. Make a new one?</p> : null}
            {unusual(readAmount().paise ?? null) ? (
              <p role="alert">You entered {formatPaise(readAmount().paise)}, which is {readAmount().paise > owedPaise ? 'much higher' : 'much lower'} than the {formatPaise(owedPaise)} due. Is that right?</p>
            ) : null}
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <Button onClick={confirmMake} disabled={busy}>{make.isPending ? 'Making' : confirm === 'replace' ? 'Make new link' : 'Yes, make the link'}</Button>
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
          <div className="stack">
            <Field
              label="Amount to ask for (Rs)"
              inputMode="decimal"
              value={amount}
              error={amountError}
              hint={owedPaise > 0 ? `Prefilled with the ${formatPaise(owedPaise)} due. Change it if you want a different amount, or clear it to show the due.` : 'Nothing is due now. Leave empty, or enter an amount.'}
              onChange={(e) => { setAmount(e.target.value); setAmountError(''); }}
            />
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <Button onClick={() => go(Boolean(active || fresh))} disabled={busy || status.isPending}>
              <Icon name="qr" size={18} />{active || fresh ? 'Make a new link' : make.isPending ? 'Making' : 'Make payment link'}
            </Button>
            {!fresh ? <Button variant="accent" onClick={sendNow} disabled={busy}><Icon name="send" size={18} />{sendReq.isPending ? 'Sending' : 'Send on WhatsApp'}</Button> : null}
            {active || fresh ? <Button variant="ghost" onClick={() => setConfirm('revoke')} disabled={busy}>Revoke</Button> : null}
          </div>
          </div>
        )}
      </div>
    </Card>
  );
}
