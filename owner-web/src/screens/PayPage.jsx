import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { getPublicPay, sendPublicPay } from '../api/payments.js';
import { formatPaise, paiseToInput, parseRupees } from '../lib/money.js';
import { formatDay } from '../lib/ist.js';
import { friendlySendError, isMobileDevice, upiAppLink, vpaOf } from '../lib/payLink.js';
import Button from '../components/Button.jsx';
import Icon from '../components/Icon.jsx';
import { Spinner } from '../components/Spinner.jsx';

// The page a tenant opens from the owner's link. No login, no cookies, no analytics, nothing stored in the browser.
// It is kept out of search engines and sends no referrer, so the secret in its address does not leak.
const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];

function useLockedMeta() {
  useEffect(() => {
    const added = [];
    for (const [name, content] of [['robots', 'noindex, nofollow'], ['referrer', 'no-referrer']]) {
      const meta = document.createElement('meta');
      meta.name = name;
      meta.content = content;
      document.head.appendChild(meta);
      added.push(meta);
    }
    const title = document.title;
    document.title = 'Pay your rent';
    return () => { added.forEach((m) => m.remove()); document.title = title; };
  }, []);
}

// The QR is drawn here, on the tenant's phone, from the upi:// link. The qrcode library is loaded only when this page needs it.
function UpiQr({ uri }) {
  const canvas = useRef(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    import('qrcode')
      .then((mod) => (mod.default || mod).toCanvas(canvas.current, uri, { width: 224, margin: 2, errorCorrectionLevel: 'M' }))
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [uri]);
  if (failed) return <p className="muted">The QR could not be drawn. Use the button below.</p>;
  return <canvas ref={canvas} className="pay-qr" width="224" height="224" role="img" aria-label="UPI QR code to pay" />;
}

function Shot({ file, onClear }) {
  const url = useMemo(() => URL.createObjectURL(file), [file]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return (
    <div className="pay-shot">
      <img src={url} alt="Your screenshot" />
      <Button variant="ghost" onClick={onClear}><Icon name="x" size={18} />Remove picture</Button>
    </div>
  );
}

function SendForm({ token, page, onSent }) {
  const [amount, setAmount] = useState(page.amount_paise > 0 ? paiseToInput(page.amount_paise) : '');
  const [utr, setUtr] = useState('');
  const [file, setFile] = useState(null);
  const [errors, setErrors] = useState({});
  const [sending, setSending] = useState(false);
  const input = useRef(null);

  function pick(e) {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (!TYPES.includes(f.type)) { setErrors((x) => ({ ...x, file: 'Choose a JPG, PNG or WebP picture.' })); return; }
    if (f.size > MAX_BYTES) { setErrors((x) => ({ ...x, file: 'The picture is too big. Use one under 5 MB.' })); return; }
    setErrors((x) => ({ ...x, file: '' }));
    setFile(f);
  }

  async function submit(e) {
    e.preventDefault();
    const next = {};
    const parsed = parseRupees(amount, { label: 'amount' });
    if (parsed.error) next.amount = parsed.error;
    else if (parsed.paise > page.max_amount_paise) next.amount = 'That amount is too high. Check it.';
    if (!/^\d{12}$/.test(utr)) next.utr = 'The payment number (UTR) has exactly 12 digits.';
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    const form = new FormData();
    form.append('utr', utr);
    form.append('amount_paise', String(parsed.paise));
    if (file) form.append('screenshot', file, file.name);
    setSending(true);
    try {
      await sendPublicPay(token, form);
      onSent({ paise: parsed.paise });
    } catch (err) {
      setErrors({ form: friendlySendError(err) });
    } finally {
      setSending(false);
    }
  }

  return (
    <form className="pay-form" onSubmit={submit} noValidate>
      <h2>I have paid</h2>
      <p className="muted">After you pay, tell your owner here. They will check it and confirm.</p>
      {errors.form ? <div className="inline-error" role="alert">{errors.form}</div> : null}

      <div className="field">
        <label htmlFor="pay-amount">Amount you paid</label>
        <div className="prefixed"><span className="pre" aria-hidden="true">₹</span>
          <input id="pay-amount" className="input" inputMode="decimal" autoComplete="off" value={amount}
            aria-invalid={errors.amount ? 'true' : undefined} aria-describedby={errors.amount ? 'pay-amount-err' : undefined}
            onChange={(e) => setAmount(e.target.value)} />
        </div>
        {errors.amount ? <span id="pay-amount-err" className="field-error" role="alert">{errors.amount}</span> : null}
      </div>

      <div className="field">
        <label htmlFor="pay-utr">Payment number (UTR), 12 digits</label>
        <input id="pay-utr" className="input" inputMode="numeric" pattern="[0-9]*" maxLength={12} autoComplete="off" placeholder="123456789012" value={utr}
          aria-invalid={errors.utr ? 'true' : undefined} aria-describedby={errors.utr ? 'pay-utr-err' : 'pay-utr-hint'}
          onChange={(e) => setUtr(e.target.value.replace(/\D/g, '').slice(0, 12))} />
        {errors.utr ? <span id="pay-utr-err" className="field-error" role="alert">{errors.utr}</span>
          : <span id="pay-utr-hint" className="muted" style={{ fontSize: 14 }}>Find it in your UPI app under the payment, called UTR or reference number.</span>}
      </div>

      <div className="field">
        <span className="group-label">Screenshot (optional)</span>
        {file ? <Shot file={file} onClear={() => setFile(null)} /> : (
          <>
            <input ref={input} className="pay-file" type="file" accept="image/jpeg,image/png,image/webp" onChange={pick} aria-label="Choose a screenshot of the payment" />
            <Button variant="ghost" onClick={() => input.current && input.current.click()}><Icon name="plus" size={18} />Add a screenshot</Button>
          </>
        )}
        {errors.file ? <span className="field-error" role="alert">{errors.file}</span> : null}
      </div>

      <Button type="submit" block disabled={sending}>{sending ? 'Sending' : 'Send to my owner'}</Button>
    </form>
  );
}

export default function PayPage() {
  const { token } = useParams();
  useLockedMeta();
  const query = useQuery({
    queryKey: ['public-pay', token],
    queryFn: () => getPublicPay(token),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const [sent, setSent] = useState(null);
  const [copied, setCopied] = useState('');
  const [more, setMore] = useState(false);

  // The WhatsApp "Pay Dues" button opens this page with ?intent=1. On a phone, hand over to the UPI app straight away (once). The app buttons and the QR
  // below stay as the fallback for browsers that block an automatic jump, and the page keeps working when the person comes back from the UPI app.
  const wantsIntent = useMemo(() => new URLSearchParams(window.location.search).get('intent') === '1', []);
  const jumped = useRef(false);
  const [opening, setOpening] = useState(false);
  const data = query.data;
  useEffect(() => {
    if (!wantsIntent || jumped.current || !data || !data.upi_uri || !isMobileDevice()) return undefined;
    const amount = data.amount_paise ?? data.outstanding_paise;
    if (!(amount > 0)) return undefined;
    jumped.current = true;
    setOpening(true);
    const t = setTimeout(() => { window.location.href = data.upi_uri; }, 400);
    const done = setTimeout(() => setOpening(false), 4000);
    return () => { clearTimeout(t); clearTimeout(done); };
  }, [wantsIntent, data]);

  let body;
  if (query.isPending) {
    body = <Spinner label="Opening your payment page" />;
  } else if (query.isError) {
    body = query.error.status === 404 ? (
      <div className="pay-card stack">
        <h1>This link is not working</h1>
        <p>The link may have been replaced or has expired. Please ask your owner to send a new payment link.</p>
      </div>
    ) : query.error.status === 429 ? (
      <div className="pay-card stack"><h1>Please wait</h1><p>Too many tries. Wait a few minutes and open the link again.</p></div>
    ) : (
      <div className="pay-card stack">
        <h1>Could not open the page</h1>
        <p>{query.error.message}</p>
        <Button onClick={() => query.refetch()}>Try again</Button>
      </div>
    );
  } else {
    const page = { ...query.data, amount_paise: query.data.amount_paise ?? query.data.outstanding_paise };
    const vpa = vpaOf(page.upi_uri);
    const waiting = page.has_pending_submission && !sent;

    async function copyText(text, done) {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(done);
      } catch {
        setCopied('Copy was blocked. Select it and copy by hand.');
      }
    }
    const rupeesText = (p) => `${Math.floor(p / 100)}${p % 100 ? `.${String(p % 100).padStart(2, '0')}` : ''}`;

    body = (
      <>
        <header className="pay-head">
          <span className="eyebrow">{page.property_name}</span>
          <h1>Hello {page.tenant_first_name}</h1>
          <p className="wrap-any">{page.unit_label} {page.unit}</p>
        </header>

        <section className="pay-card stack" aria-label="Amount to pay">
          <span className="muted">{page.amount_paise > 0 ? (page.amount_is_custom ? 'Amount your owner asked for' : 'Rent to pay') : 'Nothing is due right now'}</span>
          <span className="num pay-amount">{formatPaise(page.amount_paise)}</span>
          {page.amount_is_custom && page.outstanding_paise !== page.amount_paise ? <span className="muted">Total due right now: {formatPaise(page.outstanding_paise)}</span> : null}
          {page.overdue_paise > 0 ? <span className="pay-overdue">{formatPaise(page.overdue_paise)} of this is overdue</span> : null}
          {page.next_due_date ? <span className="muted">{page.overdue_paise > 0 ? 'Oldest due date' : 'Next due date'}: {formatDay(page.next_due_date)}</span> : null}
          {page.amount_paise > 0 ? <Button variant="ghost" onClick={() => copyText(rupeesText(page.amount_paise), 'Amount copied.')}><Icon name="check" size={18} />Copy amount</Button> : null}
        </section>

        {page.upi_uri ? (
          <section className="pay-card stack pay-pay" aria-label="Pay with UPI">
            <h2>Pay with your UPI app</h2>
            {opening ? <p className="inline-info" role="status">Opening your UPI app. If nothing opens, tap your app below.</p> : null}
            <div className="pay-apps" role="group" aria-label="Open a UPI app">
              <a className="btn pay-app" href={upiAppLink('gpay', page.upi_uri)}>Google Pay</a>
              <a className="btn pay-app" href={upiAppLink('phonepe', page.upi_uri)}>PhonePe</a>
              <a className="btn pay-app" href={upiAppLink('paytm', page.upi_uri)}>Paytm</a>
              <a className="btn pay-app ghost" href={upiAppLink('any', page.upi_uri)}>Other UPI app</a>
            </div>
            <span className="muted">Pay this UPI id{page.payee_name ? ` (${page.payee_name})` : ''}</span>
            <strong className="wrap-any pay-vpa" style={{ fontSize: 20 }}>{vpa}</strong>
            <Button block onClick={() => copyText(vpa, 'UPI ID copied.')}><Icon name="check" size={18} />Copy UPI ID</Button>
            {copied ? <p className="inline-info" role="status">{copied}</p> : null}
            <ol className="muted" style={{ fontSize: 14, paddingLeft: 20, margin: 0, display: 'grid', gap: 4, textAlign: 'left' }}>
              <li>Open your UPI app (PhonePe, Google Pay, Paytm or any other).</li>
              <li>Choose pay to a UPI id and paste the id above.</li>
              <li>Pay exactly {formatPaise(page.amount_paise)}.</li>
              <li>Come back here and send the 12 digit UTR number below.</li>
            </ol>
            <UpiQr uri={page.upi_uri} />
            <p className="muted" style={{ fontSize: 14 }}>You can also scan this with another phone's UPI app.</p>
            <a className="btn block ghost" href={page.upi_uri}><Icon name="wallet" size={18} />Try opening my UPI app</a>
            <p className="muted" style={{ fontSize: 14 }}>Some UPI apps may block this button for security and show a message about limits or risk. That is the UPI app, not this page. If that happens, pay manually with the UPI id above.</p>
          </section>
        ) : (
          <section className="pay-card stack"><p>Your owner has not set up UPI yet. Ask them how to pay, then tell them here after you have paid.</p></section>
        )}

        {sent ? (
          <section className="pay-card stack pay-done" role="status">
            <span className="pay-done-ico" aria-hidden="true"><Icon name="check" size={28} /></span>
            <h2>Sent to your owner</h2>
            <p>{formatPaise(sent.paise)} is sent. They will confirm it once they see it in their bank. You do not need to do anything else.</p>
            <Button variant="ghost" onClick={() => { setSent(null); setMore(true); }}>Send another payment</Button>
          </section>
        ) : waiting && !more ? (
          <section className="pay-card stack" role="status">
            <h2>Waiting for your owner</h2>
            <p>You already told your owner about a payment. They will confirm it soon.</p>
            <Button variant="ghost" onClick={() => setMore(true)}>I made another payment</Button>
          </section>
        ) : (
          <section className="pay-card">
            <SendForm token={token} page={page} onSent={(s) => { setSent(s); setMore(false); query.refetch(); }} />
          </section>
        )}
        <p className="muted pay-foot">Only you, your owner and CrawlUP can see this page. Do not share the link.</p>
      </>
    );
  }

  return <div className="pay-page"><div className="pay-column">{body}</div></div>;
}
