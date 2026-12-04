import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getStructure } from '../api/properties.js';
import { billSubmeter, scanSubmeter } from '../api/submeter.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { formatPaise } from '../lib/money.js';
import { todayIst } from '../lib/ist.js';
import { periodLabel } from '../lib/utilities.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Switch from '../components/Switch.jsx';
import ScanDrop, { SCAN_DOWN, SCAN_UNREAD } from '../components/ScanDrop.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const whole = (text) => (/^\d+$/.test(String(text).trim()) && Number.isSafeInteger(Number(text)) ? Number(text) : null);
const rateOk = (text) => /^\d{1,4}(\.\d{1,2})?$/.test(String(text).trim()) && Number(text) > 0;

function roomsOf(structure) {
  const out = [];
  for (const b of structure ? structure.buildings || [] : []) {
    for (const f of b.floors || []) {
      for (const r of f.rooms || []) {
        if (r.status !== 'inactive') out.push({ public_id: r.public_id, name: r.name, floor: f.label || f.name || '', building: b.name });
      }
    }
  }
  return out;
}

// Step 2 and 3: the photo has been read. Check the number, set the rate, see who pays what, post.
function ReviewBill({ scan, onAgain }) {
  const queryClient = useQueryClient();
  const [curr, setCurr] = useState(scan.reading_kwh == null ? '' : String(scan.reading_kwh));
  const [prev, setPrev] = useState('');
  const [rate, setRate] = useState(scan.rate_per_unit == null ? '' : String(scan.rate_per_unit));
  const [mode, setMode] = useState('equal');
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);

  const prevValue = scan.needs_previous_reading ? whole(prev) : scan.previous_reading;
  const currValue = whole(curr);
  const ready = currValue != null && prevValue != null && currValue > prevValue && rateOk(rate);

  const body = ready ? {
    scan_id: scan.scan_id, current_reading: currValue, rate_per_unit: rate.trim(), split_mode: mode,
    ...(scan.needs_previous_reading ? { previous_reading: prevValue } : {}),
  } : null;
  const previewQuery = useQuery({
    queryKey: ['submeter', 'preview', body],
    queryFn: () => billSubmeter({ ...body, dry_run: true }),
    enabled: ready,
    retry: false,
  });

  async function post() {
    setBusy(true);
    setError('');
    try {
      const res = await billSubmeter({ ...body, notify });
      setDone(res);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['bills'] }),
        queryClient.invalidateQueries({ queryKey: ['readings'] }),
        queryClient.invalidateQueries({ queryKey: ['utilities'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['rent'] }),
      ]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <Card title="Bill posted" className="meter-done">
        <div className="stack">
          <p className="num"><strong>{done.units_consumed} units</strong>, {formatPaise(done.total_charged_paise)} added to {done.shares.length} {done.shares.length === 1 ? 'tenant' : 'tenants'}</p>
          {done.notified.requested ? (
            <p className="muted" role="status">
              {done.notified.sent > 0 ? `WhatsApp notice sent to ${done.notified.sent}.` : done.notified.skipped === 'no_template' || done.notified.skipped === 'not_configured' ? 'WhatsApp notices are not set up on this server yet, so none were sent.' : 'No WhatsApp notice could be sent.'}
              {done.notified.failed > 0 ? ` ${done.notified.failed} failed.` : ''}
            </p>
          ) : null}
          <Link to={`/bills/${done.utility_bill_id}`} className="btn block">Open the bill</Link>
          <Button variant="ghost" block onClick={onAgain}>Scan another meter</Button>
        </div>
      </Card>
    );
  }

  return (
    <div className="meter-layout">
      <Card title={`${scan.room.name}, ${periodLabel(scan.period_ym)}`}>
        <div className="stack">
          {scan.ocr_available && scan.reading_kwh != null ? (
            <p className={`scan-read${scan.low_confidence ? ' low' : ''}`} role="status">
              Read <strong className="num">{scan.reading_kwh}</strong> from the photo{scan.confidence != null ? `, ${Math.round(scan.confidence * 100)} percent sure` : ''}.
              {scan.low_confidence ? ' It was hard to read: check it against the meter.' : ''}
            </p>
          ) : (
            <p className="inline-warn" role="note">{scan.ocr_available ? SCAN_UNREAD : SCAN_DOWN}</p>
          )}
          <Field label="Number on the meter now (kWh)" inputMode="numeric" value={curr} autoComplete="off" onChange={(e) => setCurr(e.target.value)} error={currValue == null && curr ? 'Whole numbers only.' : prevValue != null && currValue != null && currValue <= prevValue ? `This must be above the previous reading (${prevValue}).` : ''} />
          {scan.needs_previous_reading ? (
            <Field label="Number on the meter when you start" hint="Only the first time. The next scans carry on from here." inputMode="numeric" value={prev} autoComplete="off" onChange={(e) => setPrev(e.target.value)} />
          ) : (
            <div className="field"><span className="label">Previous reading</span><span className="num meter-last">{scan.previous_reading}<span className="muted"> in {periodLabel(scan.previous_period_ym)}</span></span></div>
          )}
          <Field label="Rate per unit (₹)" hint="Rupees per kWh, like 8 or 8.50." inputMode="decimal" value={rate} autoComplete="off" onChange={(e) => setRate(e.target.value)} error={rate && !rateOk(rate) ? 'Use rupees with at most 2 decimals.' : ''} />
          <fieldset className="split-mode">
            <legend className="label">Split between tenants</legend>
            <label className="radio-row"><input type="radio" name="split" checked={mode === 'equal'} onChange={() => setMode('equal')} /> <span>Equally</span></label>
            <label className="radio-row"><input type="radio" name="split" checked={mode === 'prorata'} onChange={() => setMode('prorata')} /> <span>By days stayed this month</span></label>
          </fieldset>
        </div>
      </Card>

      <div className="stack">
        <Card title="Who pays what">
          {!ready ? <p className="muted">Enter the reading and the rate to see the split.</p> : previewQuery.isPending ? <p className="muted">Working out who pays.</p> : previewQuery.isError ? <p className="inline-warn" role="alert">{previewQuery.error.message}</p> : (
            <div className="stack">
              <p className="num"><strong>{previewQuery.data.units_consumed} units</strong> at {formatPaise(previewQuery.data.rate_per_unit_paise)}</p>
              <div className="bill-amount num">{formatPaise(previewQuery.data.total_amount_paise)}</div>
              <ul className="bill-share-list" aria-label="Share of each tenant">
                {previewQuery.data.shares.map((s) => (
                  <li key={s.tenancy_id} className="bill-share">
                    <div className="rc-row-text"><strong className="wrap-any">{s.tenant_name}</strong><span className="muted wrap-any">{s.unit_label}{mode === 'prorata' ? `, ${s.days} days` : ''}</span></div>
                    <span className="num bill-share-amt">{formatPaise(s.amount_paise)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Switch label="Send a WhatsApp notice to each tenant" hint="Needs the WhatsApp bill template to be set up on the server." checked={notify} onChange={setNotify} />
        <Button block disabled={!ready || busy || previewQuery.isError || previewQuery.isPending} onClick={post}>{busy ? 'Posting' : 'Post bill to tenants'}</Button>
        <Button variant="ghost" block onClick={onAgain}>Scan again</Button>
      </div>
    </div>
  );
}

export default function ScanMeter() {
  const { propertiesQuery, properties, propertyId, isAll } = useSelectedProperty();
  const [picked, setPicked] = useState('');
  const pid = isAll ? picked : propertyId;
  const [roomId, setRoomId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [scan, setScan] = useState(null);

  const structureQuery = useQuery({ queryKey: ['structure', pid], queryFn: () => getStructure(pid), enabled: Boolean(pid) });
  const rooms = useMemo(() => roomsOf(structureQuery.data), [structureQuery.data]);

  async function onFile(file) {
    if (!roomId) { setError('Pick the room first.'); return; }
    if (file.size > 5 * 1024 * 1024) { setError('The photo is too large (5 MB at most).'); return; }
    setBusy(true);
    setError('');
    try {
      setScan(await scanSubmeter(roomId, file, todayIst().slice(0, 7)));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const header = <PageHeader eyebrow="Utilities" title="Scan sub-meter" />;
  if (propertiesQuery.isPending) return <AppShell>{header}<ScreenSkeleton /></AppShell>;

  return (
    <AppShell>
      {header}
      <div className="stack meter-page">
        {scan ? <ReviewBill key={scan.scan_id} scan={scan} onAgain={() => setScan(null)} /> : (
          <Card title="Take a photo of the meter">
            <div className="stack">
              {isAll ? (
                <Field label="Property">
                  {(p) => (
                    <select {...p} className="select" value={picked} onChange={(e) => { setPicked(e.target.value); setRoomId(''); }}>
                      <option value="">Pick a property</option>
                      {properties.map((x) => <option key={x.public_id} value={x.public_id}>{x.name}</option>)}
                    </select>
                  )}
                </Field>
              ) : null}
              {!pid ? <EmptyState icon="bolt" title="Pick a property" text="Choose the property of the meter." /> : structureQuery.isPending ? <ScreenSkeleton /> : structureQuery.isError ? <ErrorState error={structureQuery.error} onRetry={() => structureQuery.refetch()} /> : rooms.length === 0 ? (
                <EmptyState icon="bolt" title="No rooms yet" text="Add a room first, then scan its meter." action={<Link className="btn" to="/rooms/add">Add a room</Link>} />
              ) : (
                <>
                  <Field label="Room">
                    {(p) => (
                      <select {...p} className="select" value={roomId} onChange={(e) => { setRoomId(e.target.value); setError(''); }}>
                        <option value="">Pick a room</option>
                        {rooms.map((r) => <option key={r.public_id} value={r.public_id}>{r.name}{r.floor ? `, ${r.floor}` : ''}</option>)}
                      </select>
                    )}
                  </Field>
                  {error ? <div className="inline-error" role="alert">{error}</div> : null}
                  <ScanDrop label="Take or choose a photo of the meter" hint="Make sure the digits are in the picture and sharp." camera busy={busy} disabled={!roomId} onFile={onFile} testId="meter-scan-drop" />
                  <p className="muted">The photo is read for you. You check the number before anything is charged.</p>
                </>
              )}
            </div>
          </Card>
        )}
        <p className="muted"><Link to="/meters">Enter a reading by hand instead</Link></p>
      </div>
    </AppShell>
  );
}
