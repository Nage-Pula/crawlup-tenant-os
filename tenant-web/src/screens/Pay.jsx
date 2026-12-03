import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getPay, listSubmissions, scanPayment, submitPayment } from '../api/me.js';
import { useTenancy } from '../state/useTenancy.jsx';
import { trackFeature } from '../lib/tracker.js';
import { formatPaise, paiseToInput, parseRupees } from '../lib/money.js';
import { formatIstDay } from '../lib/datetime.js';
import TenantShell from '../components/TenantShell.jsx';
import Card from '../components/Card.jsx';
import Badge from '../components/Badge.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import ManualPay from '../components/ManualPay.jsx';
import QrCode from '../components/QrCode.jsx';
import ScanDrop from '../components/ScanDrop.jsx';
import QueryView from '../components/QueryView.jsx';

const STATUS = { pending_verification: 'Waiting for your host', verified: 'Confirmed', rejected: 'Not accepted' };

function Submit({ tenancy, pay }) {
  const qc = useQueryClient();
  const [utr, setUtr] = useState('');
  const [amount, setAmount] = useState(paiseToInput(pay.outstanding_paise || 0));
  const [shot, setShot] = useState(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);

  const send = useMutation({
    mutationFn: () => {
      const a = parseRupees(amount);
      if (a.error) throw { message: a.error };
      return submitPayment(tenancy, { utr: utr.trim(), amountPaise: a.paise, screenshot: shot });
    },
    onSuccess: () => { trackFeature('tenant_utr_submitted'); setSent(true); setUtr(''); setShot(null); setError(''); qc.invalidateQueries({ queryKey: ['submissions'] }); qc.invalidateQueries({ queryKey: ['pay'] }); },
    onError: (err) => setError(err.status === 409 ? 'This UTR is already used. Check the number in your UPI app.' : err.status === 429 ? 'Several payments are already waiting for your host. Please wait for them to be confirmed.' : err.message),
  });

  async function read(file) {
    setScanBusy(true); setNote(''); setShot(file);
    try {
      const res = await scanPayment(tenancy, file);
      trackFeature('tenant_scan_used');
      if (res.ocr_available === false) setNote('We could not read the picture. Type the UTR below.');
      else {
        if (res.utr_number) setUtr(res.utr_number);
        if (res.amount_paise) setAmount(paiseToInput(res.amount_paise));
        setNote(res.utr_number || res.amount_paise ? 'We filled in what we could read. Please check it.' : 'We could not read the picture. Type the UTR below.');
      }
    } catch { setNote('We could not read the picture. Type the UTR below.'); } finally { setScanBusy(false); }
  }

  if (sent) {
    return (
      <Card title="Sent to your host">
        <div className="stack">
          <div className="notice blue" role="status"><strong>Thank you</strong><span>Your host will check the payment and confirm it. You will see it under Payments once it is confirmed.</span></div>
          <Button variant="ghost" onClick={() => setSent(false)}>Send another</Button>
        </div>
      </Card>
    );
  }
  const utrOk = /^\d{12}$/.test(utr.trim());
  return (
    <Card title="I have paid">
      <form className="stack" onSubmit={(e) => { e.preventDefault(); setError(''); send.mutate(); }} noValidate>
        <p className="muted" style={{ fontSize: 14 }}>After paying in your UPI app, send the 12 digit UTR number here. Your host confirms it.</p>
        <ScanDrop label="Upload payment screenshot" hint="We read the UTR and amount from it (optional)." busy={scanBusy} onFile={read} testId="pay-scan-input" />
        {note ? <p className="inline-note" role="note">{note}</p> : null}
        <Field label="UTR number (12 digits)" inputMode="numeric" maxLength={12} value={utr} onChange={(e) => setUtr(e.target.value.replace(/\D/g, ''))} error={utr && !utrOk ? 'The UTR is exactly 12 digits.' : ''} />
        <Field label="Amount paid (rupees)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Button type="submit" block disabled={send.isPending || !utrOk}>{send.isPending ? 'Sending' : 'Send to my host'}</Button>
      </form>
    </Card>
  );
}

export default function Pay() {
  const { tenancy } = useTenancy();
  const [qrFailed, setQrFailed] = useState(false);
  const pay = useQuery({ queryKey: ['pay', tenancy], queryFn: () => getPay(tenancy), enabled: Boolean(tenancy) });
  const subs = useQuery({ queryKey: ['submissions', tenancy], queryFn: () => listSubmissions(tenancy), enabled: Boolean(tenancy) });
  useEffect(() => { trackFeature('tenant_pay_opened'); }, []);
  return (
    <TenantShell title="Pay" eyebrow="Rent">
      {!tenancy ? <p className="muted">No stay yet.</p> : (
        <QueryView query={pay}>
          {(p) => (
            <div className="pay-layout" style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', alignItems: 'start' }}>
              <div className="stack">
                <Card title="Pay by UPI id">
                  {!p.active ? <p className="muted">This stay has ended, so payments are closed.</p> : !p.upi_vpa ? (
                    <p className="muted">Your host has not added a UPI id yet. Please contact your host.</p>
                  ) : (
                    <div className="stack" style={{ alignItems: 'center' }}>
                      <ManualPay vpa={p.upi_vpa} payee={p.payee_name} amountPaise={p.outstanding_paise} uri={p.upi_uri}>
                        {!qrFailed ? (
                          <div className="stack" style={{ alignItems: 'center', gap: 6 }}>
                            <QrCode value={p.upi_uri} onFail={() => setQrFailed(true)} />
                            <span className="muted" style={{ fontSize: 14 }}>Or scan this QR with another phone's UPI app.</span>
                          </div>
                        ) : null}
                      </ManualPay>
                      {p.outstanding_paise === 0 ? <p className="muted">Nothing is due now. You can still pay in advance.</p> : null}
                    </div>
                  )}
                </Card>
              </div>
              <div className="stack">
                {p.active && p.upi_vpa ? <Submit key={tenancy} tenancy={tenancy} pay={p} /> : null}
                <QueryView query={subs}>
                  {(s) => s.items.length === 0 ? null : (
                    <Card title="Your payment claims">
                      <div className="stack" style={{ gap: 0 }}>
                        {s.items.map((x) => (
                          <div className="list-row" key={x.public_id}>
                            <div className="grow"><span className="t">{formatPaise(x.amount_paise)}</span><span className="s wrap-any">UTR {x.utr_number}, {formatIstDay(x.submitted_at)}{x.reject_reason ? `, ${x.reject_reason}` : ''}{x.receipt_no ? `, receipt ${x.receipt_no}` : ''}</span></div>
                            <Badge>{STATUS[x.status]}</Badge>
                          </div>
                        ))}
                      </div>
                    </Card>
                  )}
                </QueryView>
              </div>
            </div>
          )}
        </QueryView>
      )}
    </TenantShell>
  );
}
