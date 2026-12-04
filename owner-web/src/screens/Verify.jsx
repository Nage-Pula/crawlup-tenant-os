import { trackFeature } from '../lib/pxTracker.js';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { approveSubmission, fetchScreenshot, listSubmissions, rejectSubmission } from '../api/payments.js';
import { scanPayment } from '../api/ocr.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { useRefreshMoney } from '../state/useMoney.js';
import { useAuth } from '../state/AuthContext.jsx';
import DeleteRecordDialog from '../components/DeleteRecord.jsx';
import { deleteSubmission } from '../api/records.js';
import { formatPaise, paiseToInput, parseRupees } from '../lib/money.js';
import { formatIstDay, formatIstTime } from '../lib/datetime.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Badge from '../components/Badge.jsx';
import Button from '../components/Button.jsx';
import Chip from '../components/Chip.jsx';
import ChipRow from '../components/ChipRow.jsx';
import Icon from '../components/Icon.jsx';
import ScanDrop, { LowConfidence, SCAN_DOWN, SCAN_UNREAD } from '../components/ScanDrop.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const TABS = [
  { key: 'pending_verification', label: 'To verify' },
  { key: 'verified', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
];

export const CHECK_NOTE = 'Check this UTR in your bank or UPI app before you approve. A screenshot is not proof of money.';

// The screenshot is behind the login, so it is fetched with the token and shown from a blob address that lives as long as this view.
function useShotUrl(id, enabled) {
  const query = useQuery({ queryKey: ['submissions', 'shot', id], queryFn: () => fetchScreenshot(id), enabled, staleTime: Infinity, gcTime: 5 * 60 * 1000, retry: false });
  const url = useMemo(() => (query.data ? URL.createObjectURL(query.data) : null), [query.data]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return { url, query };
}

function Shot({ id }) {
  const [big, setBig] = useState(false);
  const { url, query } = useShotUrl(id, true);
  useEffect(() => {
    if (!big) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setBig(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [big]);
  if (query.isPending) return <span className="shot-thumb loading" aria-label="Loading screenshot" />;
  if (query.isError || !url) return <span className="muted shot-missing">Screenshot could not be loaded</span>;
  return (
    <>
      <button type="button" className="shot-thumb" aria-label="View the screenshot larger" onClick={() => setBig(true)}>
        <img src={url} alt="Screenshot sent by the tenant" />
      </button>
      {big ? (
        <div className="shot-backdrop" onClick={() => setBig(false)}>
          <div className="shot-dialog" role="dialog" aria-modal="true" aria-label="Screenshot" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="icon-btn shot-close" aria-label="Close the screenshot" onClick={() => setBig(false)}><Icon name="x" /></button>
            <img src={url} alt="Screenshot sent by the tenant, large" />
          </div>
        </div>
      ) : null}
    </>
  );
}

// Cross-check the claim with a screenshot of the bank or UPI app. A badge only: the owner still decides.
function CheckScreenshot({ sub, amountPaise, onUseAmount }) {
  const [scan, setScan] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  async function read(file) {
    setBusy(true); setNote(''); setScan(null);
    try {
      const res = await scanPayment(file, sub.tenancy.public_id);
      trackFeature('ocr_scan_payment', { screen: 'verify' });
      if (res.ocr_available === false) setNote(SCAN_DOWN);
      else if (!res.utr_number && !res.amount_paise) setNote(SCAN_UNREAD);
      else setScan(res);
    } catch (err) { setNote(err.message || SCAN_DOWN); } finally { setBusy(false); }
  }
  let badge = null;
  if (scan) {
    // The claim itself is the one use of this UTR, so "already used" here means the screenshot shows a different UTR.
    if (scan.utr_number && scan.utr_number !== sub.utr_number) badge = <span className="badge overdue scan-badge" data-testid="scan-badge" role="status">UTR differs from the claim{scan.duplicate ? ' and is already used' : ''}</span>;
    else if (scan.amount_paise && scan.amount_paise !== amountPaise) badge = <span className="badge pending scan-badge" data-testid="scan-badge" role="status">Amount differs: screenshot shows {formatPaise(scan.amount_paise)}</span>;
    else if (scan.utr_number && scan.amount_paise) badge = <span className="badge scan-badge ok" data-testid="scan-badge" role="status">UTR and amount matched</span>;
    else badge = <span className="badge pending scan-badge" data-testid="scan-badge" role="status">Read, please check the values</span>;
  }
  return (
    <div className="stack" style={{ gap: 8 }}>
      <ScanDrop label="Upload payment screenshot" hint="Checks the UTR and amount against the claim." busy={busy} onFile={read} testId="verify-scan-input" />
      {note ? <p className="inline-note scan-note" role="note" data-testid="scan-error">{note}</p> : null}
      {badge}
      {scan ? <LowConfidence confidence={scan.confidence} /> : null}
      {scan && scan.amount_paise && scan.amount_paise !== amountPaise ? <Button variant="ghost" className="small" onClick={() => onUseAmount(scan.amount_paise)}>Use {formatPaise(scan.amount_paise)}</Button> : null}
    </div>
  );
}

function Decide({ sub }) {
  const navigate = useNavigate();
  const refresh = useRefreshMoney();
  const [mode, setMode] = useState(null);       // null | approve | reject
  const [amount, setAmount] = useState(paiseToInput(sub.amount_paise));
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [large, setLarge] = useState(null);      // paise waiting for the "approve anyway" step

  const approve = useMutation({
    mutationFn: (body) => approveSubmission(sub.public_id, body),
    onSuccess: async (res) => {
      trackFeature('payment_verified');
      await refresh();
      // The receipt opens at once, with Share on WhatsApp.
      navigate(`/payments/${res.payment.public_id}`);
    },
    onError: async (err, body) => {
      if (err.status === 400 && /too high/.test(err.message) && !body.confirm_large) { setLarge(body.amount_paise); setError(''); return; }
      setLarge(null);
      setError(err.message);
      if (err.status === 409) await refresh();
    },
  });
  const reject = useMutation({
    mutationFn: () => rejectSubmission(sub.public_id, reason.trim()),
    onSuccess: async () => { trackFeature('payment_rejected'); await refresh(); },
    onError: async (err) => { setError(err.message); if (err.status === 409) await refresh(); },
  });

  function submitApprove(e) {
    e.preventDefault();
    const parsed = parseRupees(amount, { label: 'amount' });
    if (parsed.error) { setError(parsed.error); return; }
    setError(''); setLarge(null);
    approve.mutate({ amount_paise: parsed.paise, ...(note.trim() ? { note: note.trim() } : {}) });
  }
  function submitReject(e) {
    e.preventDefault();
    const text = reason.trim();
    if (text.length < 3 || text.length > 200) { setError('Write a reason of 3 to 200 characters. The tenant can send the payment again.'); return; }
    setError('');
    reject.mutate();
  }

  if (mode === 'approve') {
    return (
      <form className="stack decide" onSubmit={submitApprove} noValidate>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <CheckScreenshot sub={sub} amountPaise={parseRupees(amount, { label: 'amount' }).paise} onUseAmount={(p) => { setAmount(paiseToInput(p)); setLarge(null); }} />
        <div className="field">
          <label htmlFor={`amt-${sub.public_id}`}>Amount to record</label>
          <div className="prefixed"><span className="pre" aria-hidden="true">₹</span>
            <input id={`amt-${sub.public_id}`} className="input" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => { setAmount(e.target.value); setLarge(null); }} />
          </div>
          <span className="muted" style={{ fontSize: 14 }}>The tenant said {formatPaise(sub.amount_paise)}. Change it if your bank shows another amount.</span>
        </div>
        <div className="field">
          <label htmlFor={`note-${sub.public_id}`}>Note (optional)</label>
          <input id={`note-${sub.public_id}`} className="input" value={note} maxLength={255} autoComplete="off" onChange={(e) => setNote(e.target.value)} />
        </div>
        {large ? (
          <div className="inline-error" role="alert">
            {formatPaise(large)} is more than 12 months of rent. Is the amount right?
            <div className="row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
              <Button variant="danger" disabled={approve.isPending} onClick={() => approve.mutate({ amount_paise: large, confirm_large: true, ...(note.trim() ? { note: note.trim() } : {}) })}>Yes, approve {formatPaise(large)}</Button>
              <Button variant="ghost" onClick={() => setLarge(null)}>No, change it</Button>
            </div>
          </div>
        ) : null}
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <Button type="submit" disabled={approve.isPending}>{approve.isPending ? 'Approving' : 'Approve and record'}</Button>
          <Button variant="ghost" onClick={() => { setMode(null); setError(''); setLarge(null); }}>Cancel</Button>
        </div>
      </form>
    );
  }
  if (mode === 'reject') {
    return (
      <form className="stack decide" onSubmit={submitReject} noValidate>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <div className="field">
          <label htmlFor={`why-${sub.public_id}`}>Why are you rejecting it? (required)</label>
          <input id={`why-${sub.public_id}`} className="input" value={reason} maxLength={200} autoComplete="off" placeholder="For example: not received in my bank" onChange={(e) => setReason(e.target.value)} />
        </div>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <Button type="submit" variant="danger" disabled={reject.isPending}>{reject.isPending ? 'Rejecting' : 'Reject'}</Button>
          <Button variant="ghost" onClick={() => { setMode(null); setError(''); }}>Cancel</Button>
        </div>
      </form>
    );
  }
  return (
    <div className="stack">
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <Button onClick={() => { setMode('approve'); setError(''); }}><Icon name="check" size={18} />Approve</Button>
        <Button variant="ghost" onClick={() => { setMode('reject'); setError(''); }}>Reject</Button>
      </div>
    </div>
  );
}

function SubmissionCard({ sub, showProperty }) {
  const waiting = sub.status === 'pending_verification';
  const { user } = useAuth();
  const owner = Boolean(user && user.role === 'owner');
  const refresh = useRefreshMoney();
  const [deleting, setDeleting] = useState(false);
  return (
    <Card className="verify-card">
      <div className="stack">
        <div className="row between" style={{ alignItems: 'flex-start', gap: 12 }}>
          <div className="stack" style={{ gap: 2, minWidth: 0 }}>
            <Link to={`/tenants/${sub.tenant.public_id}`} className="wrap-any verify-name">{sub.tenant.name}</Link>
            <span className="muted wrap-any" style={{ fontSize: 14 }}>{sub.unit_label}{showProperty ? `, ${sub.property.name}` : ''}</span>
          </div>
          <span className="num verify-amount">{formatPaise(sub.amount_paise)}</span>
        </div>
        <div className="list-row"><span className="k">UTR</span><span className="v num wrap-any">{sub.utr_number}</span></div>
        <div className="list-row"><span className="k">Sent</span><span className="v">{formatIstDay(sub.submitted_at)}, {formatIstTime(sub.submitted_at)}</span></div>
        {waiting ? <div className="list-row"><span className="k">Owes now</span><span className="v num">{formatPaise(sub.tenancy.outstanding_paise)}</span></div> : null}
        {sub.has_screenshot ? <Shot id={sub.public_id} /> : <span className="muted" style={{ fontSize: 14 }}>No screenshot sent.</span>}

        {waiting ? (
          <>
            <p className="verify-note" role="note">{CHECK_NOTE}</p>
            <Decide sub={sub} />
          </>
        ) : sub.status === 'verified' ? (
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <Badge tone="paid">Approved</Badge>
            {sub.payment ? <Link to={`/payments/${sub.payment.public_id}`} className="tap-link">Receipt {sub.payment.receipt_no}</Link> : null}
          </div>
        ) : (
          <div className="stack" style={{ gap: 6 }}>
            <Badge tone="overdue">Rejected</Badge>
            {sub.reject_reason ? <span className="wrap-any" style={{ fontSize: 14 }}>{sub.reject_reason}</span> : null}
          </div>
        )}
        {owner ? <button type="button" className="del-link" onClick={() => setDeleting(true)}><Icon name="trash" size={16} />{sub.status === 'verified' ? 'Delete claim and undo payment' : 'Delete claim'}</button> : null}
        {deleting ? (
          <DeleteRecordDialog title="Delete this payment claim?" confirmLabel="Delete claim" onClose={(done) => { setDeleting(false); if (done) refresh(); }}
            run={async (reason) => { await deleteSubmission(sub.public_id, reason); await refresh(); }}>
            <p>{sub.status === 'verified' ? `The payment it made (${formatPaise(sub.amount_paise)}) is removed with it and the amount due is restored straight away.` : 'The claim is removed from the list. No money changes.'} It cannot be undone.</p>
          </DeleteRecordDialog>
        ) : null}
      </div>
    </Card>
  );
}

export default function Verify() {
  const { scope, isAll } = useSelectedProperty();
  const [tab, setTab] = useState('pending_verification');
  const query = useInfiniteQuery({
    queryKey: ['submissions', 'list', scope, tab],
    queryFn: ({ pageParam }) => listSubmissions({ status: tab, property_id: scope && scope !== 'all' ? scope : undefined, limit: 20, before: pageParam }),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.next_cursor || undefined,
    enabled: Boolean(scope),
  });
  const items = query.data ? query.data.pages.flatMap((p) => p.submissions) : [];

  return (
    <AppShell>
      <PageHeader title="Payments to verify" />
      <div className="stack verify-list">
        <ChipRow role="group" aria-label="Show">
          {TABS.map((t) => <Chip key={t.key} active={tab === t.key} onClick={() => setTab(t.key)}>{t.label}</Chip>)}
        </ChipRow>

        {query.isPending ? <ScreenSkeleton /> : query.isError ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState
            icon="wallet"
            title={tab === 'pending_verification' ? 'Nothing to verify' : tab === 'verified' ? 'No approved payments yet' : 'No rejected payments'}
            text={tab === 'pending_verification' ? 'When a tenant pays with their payment link and sends the UTR, it shows up here for you to check.' : undefined}
          />
        ) : (
          <>
            {items.map((s) => <SubmissionCard key={s.public_id} sub={s} showProperty={isAll} />)}
            {query.hasNextPage ? <Button variant="ghost" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>{query.isFetchingNextPage ? 'Loading' : 'Show more'}</Button> : null}
          </>
        )}
      </div>
    </AppShell>
  );
}
