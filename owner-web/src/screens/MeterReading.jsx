import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getSplitPreview, getUtilities, listReadings, postReading } from '../api/utilities.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { formatPaise } from '../lib/money.js';
import { todayIst } from '../lib/ist.js';
import { TYPE_LABEL, currentMonth, periodLabel } from '../lib/utilities.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const whole = (text) => (/^\d+$/.test(String(text).trim()) && Number.isSafeInteger(Number(text)) ? Number(text) : null);

function meterName(a) {
  const base = a.utility_type === 'other' && a.label ? a.label : TYPE_LABEL[a.utility_type];
  return `${base}${a.room ? `, room ${a.room.name}` : ', whole property'}`;
}

function ReadingForm({ account, onDone }) {
  const queryClient = useQueryClient();
  const readingsQuery = useQuery({ queryKey: ['readings', account.public_id], queryFn: () => listReadings(account.public_id) });
  const [month, setMonth] = useState(currentMonth(todayIst()));
  const [prev, setPrev] = useState('');
  const [curr, setCurr] = useState('');
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState(null);
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const readings = readingsQuery.data ? readingsQuery.data.readings : [];
  const last = readings[0] || null;
  const rate = readingsQuery.data ? readingsQuery.data.utility_account.rate_paise : account.rate_paise;
  const needPhoto = readingsQuery.data ? readingsQuery.data.utility_account.require_photo : account.require_photo;
  const prevValue = last ? last.curr_reading : whole(prev);
  const currValue = whole(curr);
  const ok = prevValue != null && currValue != null && currValue >= prevValue && rate != null;
  const units = ok ? currValue - prevValue : null;
  // BigInt keeps a large reading exact, the same sum the server does.
  const amount = ok ? Number(BigInt(units) * BigInt(rate)) : null;

  const previewQuery = useQuery({
    queryKey: ['readings', 'preview', account.public_id, amount, month],
    queryFn: () => getSplitPreview(account.public_id, { amount_paise: amount, period_ym: month }),
    enabled: ok && amount > 0 && /^\d{4}-\d{2}$/.test(month) && Number.isSafeInteger(amount),
    retry: false,
  });

  async function submit(e) {
    e.preventDefault();
    const found = {};
    if (!/^\d{4}-\d{2}$/.test(month)) found.month = 'Pick the month of the reading.';
    if (!last && whole(prev) == null) found.prev = 'Enter the number on the meter when you start.';
    if (whole(curr) == null) found.curr = 'Enter the number on the meter now.';
    else if (prevValue != null && currValue < prevValue) found.curr = `This cannot be below the last reading (${prevValue}).`;
    if (needPhoto && !photo) found.photo = 'A photo of the meter is needed.';
    if (photo && photo.size > 5 * 1024 * 1024) found.photo = 'The photo is too large (5 MB at most).';
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const form = new FormData();
    form.append('period_ym', month);
    form.append('curr_reading', String(currValue));
    if (!last) form.append('prev_reading', String(whole(prev)));
    if (note.trim()) form.append('note', note.trim());
    if (photo) form.append('photo', photo);
    setBusy(true);
    setError('');
    try {
      const res = await postReading(account.public_id, form);
      setResult(res);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['readings'] }),
        queryClient.invalidateQueries({ queryKey: ['bills'] }),
        queryClient.invalidateQueries({ queryKey: ['utilities'] }),
      ]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (readingsQuery.isPending) return <ScreenSkeleton />;
  if (readingsQuery.isError) return <ErrorState error={readingsQuery.error} onRetry={() => readingsQuery.refetch()} />;

  if (result) {
    return (
      <Card title="Reading saved" className="meter-done">
        <div className="stack">
          <p className="num"><strong>{result.reading.units} units</strong>, {formatPaise(result.reading.amount_paise)}</p>
          {result.bill ? (
            <>
              <p className="muted">A bill is waiting for your review. Nothing is charged to the tenants until you add it.</p>
              <Link to={`/bills/${result.bill.public_id}`} className="btn block">Review the bill</Link>
            </>
          ) : <p className="muted">{result.note || 'No bill was made.'}</p>}
          <Button variant="ghost" block onClick={() => onDone()}>Enter another reading</Button>
        </div>
      </Card>
    );
  }

  return (
    <div className="meter-layout">
      <Card title="New reading">
        <form className="stack" onSubmit={submit} noValidate aria-label="Meter reading">
          {error ? <div className="inline-error" role="alert">{error}</div> : null}
          <Field label="Month" type="month" error={errors.month} value={month} onChange={(e) => setMonth(e.target.value)} />
          {last ? (
            <div className="field"><span className="label">Last reading</span><span className="num meter-last">{last.curr_reading}<span className="muted"> in {periodLabel(last.period_ym)}</span></span></div>
          ) : (
            <Field label="Number on the meter now, to start from" hint="Only the first time. The next readings carry on from here." inputMode="numeric" error={errors.prev} value={prev} autoComplete="off" onChange={(e) => setPrev(e.target.value)} />
          )}
          <Field label={last ? 'Number on the meter now' : 'Reading to charge up to'} inputMode="numeric" error={errors.curr} value={curr} autoComplete="off" onChange={(e) => setCurr(e.target.value)} />
          <Field label={needPhoto ? 'Photo of the meter' : 'Photo of the meter (optional)'} error={errors.photo}>
            {(p) => <input {...p} className="input" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(e) => setPhoto(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />}
          </Field>
          <Field label="Note (optional)" value={note} maxLength={255} autoComplete="off" onChange={(e) => setNote(e.target.value)} />
          <Button type="submit" block disabled={busy}>{busy ? 'Saving' : 'Save reading'}</Button>
        </form>
      </Card>

      <div className="stack">
        <Card title="What it comes to">
          {ok ? (
            <div className="stack">
              <p className="num"><strong>{units} units</strong> at {formatPaise(rate)}</p>
              <div className="bill-amount num">{formatPaise(amount)}</div>
              {amount === 0 ? <p className="muted">No units used, so there is no bill.</p> : previewQuery.isPending ? <p className="muted">Working out who pays.</p> : previewQuery.isError ? <p className="muted">{previewQuery.error.message}</p> : (
                <>
                  {previewQuery.data.note ? <p className="inline-note" role="note">{previewQuery.data.note}</p> : null}
                  {!Array.isArray(previewQuery.data.shares) || previewQuery.data.shares.length === 0 ? <p className="muted">Nobody is living there, so the owner pays this one.</p> : (
                    <ul className="bill-share-list" aria-label="Share of each tenant">
                      {previewQuery.data.shares.map((s) => (
                        <li key={s.tenancy_id} className="bill-share">
                          <div className="rc-row-text"><strong className="wrap-any">{s.tenant_name}</strong><span className="muted wrap-any">{s.unit_label}</span></div>
                          <span className="num bill-share-amt">{formatPaise(s.amount_paise)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          ) : <p className="muted">Enter the reading to see the amount and the share of each tenant.</p>}
        </Card>
        {readings.length > 0 ? (
          <Card title="Earlier readings">
            <ul className="bill-share-list">
              {readings.slice(0, 6).map((r) => (
                <li key={r.public_id} className="bill-share">
                  <div className="rc-row-text"><strong>{periodLabel(r.period_ym)}</strong><span className="muted num">{r.prev_reading} to {r.curr_reading}, {r.units} units</span></div>
                  <span className="num bill-share-amt">{formatPaise(r.amount_paise)}</span>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>
    </div>
  );
}

export default function MeterReading() {
  const [params, setParams] = useSearchParams();
  const { propertiesQuery, properties, propertyId, isAll } = useSelectedProperty();
  const [pickedProperty, setPickedProperty] = useState('');
  const pid = isAll ? pickedProperty : propertyId;
  const [formKey, setFormKey] = useState(0);
  const accountsQuery = useQuery({ queryKey: ['utilities', pid], queryFn: () => getUtilities(pid), enabled: Boolean(pid) });
  const meters = useMemo(
    () => (accountsQuery.data ? accountsQuery.data.utility_accounts : []).filter((a) => a.charge_method === 'submeter' && (a.room || a.meter_scope === 'property')),
    [accountsQuery.data]
  );
  const wanted = params.get('account');
  const chosen = meters.find((m) => m.public_id === wanted) || (meters.length === 1 ? meters[0] : null);

  const header = <PageHeader eyebrow="Submeter" title="Meter reading" actions={<Link to="/meters/scan" className="icon-btn" aria-label="Scan sub-meter photo" title="Scan sub-meter photo"><Icon name="camera" /></Link>} />;
  if (propertiesQuery.isPending) return <AppShell>{header}<ScreenSkeleton /></AppShell>;

  return (
    <AppShell>
      {header}
      <div className="stack meter-page">
        <Card>
          <div className="stack">
            {isAll ? (
              <Field label="Property">
                {(p) => (
                  <select {...p} className="select" value={pickedProperty} onChange={(e) => { setPickedProperty(e.target.value); setParams({}); }}>
                    <option value="">Pick a property</option>
                    {properties.map((x) => <option key={x.public_id} value={x.public_id}>{x.name}</option>)}
                  </select>
                )}
              </Field>
            ) : null}
            {pid && accountsQuery.isSuccess && meters.length > 1 ? (
              <Field label="Which meter">
                {(p) => (
                  <select {...p} className="select" value={chosen ? chosen.public_id : ''} onChange={(e) => { setFormKey((k) => k + 1); setParams(e.target.value ? { account: e.target.value } : {}); }}>
                    <option value="">Pick a meter</option>
                    {meters.map((m) => <option key={m.public_id} value={m.public_id}>{meterName(m)}</option>)}
                  </select>
                )}
              </Field>
            ) : null}
            {chosen && meters.length === 1 ? <p className="row" style={{ gap: 8 }}><Icon name="bolt" size={18} /><strong>{meterName(chosen)}</strong></p> : null}
          </div>
        </Card>
        {!pid ? <EmptyState icon="bolt" title="Pick a property" text="Choose the property of the meter." /> : accountsQuery.isPending ? <ScreenSkeleton /> : accountsQuery.isError ? <ErrorState error={accountsQuery.error} onRetry={() => accountsQuery.refetch()} /> : meters.length === 0 ? (
          <EmptyState icon="bolt" title="No meter to read" text="Set a utility to Submeter and add the meter of each room in Property settings, Utilities." action={<Link className="btn" to="/properties/settings?tab=utilities">Open Utilities settings</Link>} />
        ) : chosen ? <ReadingForm key={`${chosen.public_id}-${formKey}`} account={chosen} onDone={() => setFormKey((k) => k + 1)} /> : <EmptyState icon="bolt" title="Pick a meter" text="Choose the meter you are reading." />}
      </div>
    </AppShell>
  );
}
