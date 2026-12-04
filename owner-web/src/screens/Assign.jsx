import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { getConfig } from '../api/properties.js';
import { addOccupant, createTenancy, getTenancyDefaults, listTenants } from '../api/rent.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { useRefreshMoney } from '../state/useMoney.js';
import { formatPaise, paiseToInput, parseRupees } from '../lib/money.js';
import { todayIst, addDaysYmd, formatMonth, parseYmd } from '../lib/ist.js';
import { firstBill } from '../lib/billPreview.js';
import { GST_RATES, bpsToPct, gstLabel, pctToBps } from '../lib/propertyConfig.js';
import { isWholeUnit, unitWord } from '../lib/units.js';
import { sortFloors, sortNatural } from '../lib/naturalSort.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Switch from '../components/Switch.jsx';
import Icon from '../components/Icon.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import PropertyChooser from '../components/PropertyChooser.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

// Every unit or bed that can take a tenant right now: active, and not occupied. Beds of bed based rooms, whole units as one.
function freeUnits(structure) {
  const out = [];
  for (const b of structure.buildings) {
    for (const fl of sortFloors(b.floors)) {
      for (const room of sortNatural(fl.rooms, 'name')) {
        if (room.status && room.status !== 'active') continue;
        const place = `${fl.label}${structure.buildings.length > 1 ? `, ${b.name}` : ''}`;
        if (isWholeUnit(room)) {
          if (room.occupancy_status === 'occupied') continue;
          out.push({
            key: `room:${room.public_id}`, roomId: room.public_id, bedId: null, room, place,
            label: `${unitWord(room)} ${room.name}`,
            rentPaise: room.monthly_rent_paise != null ? room.monthly_rent_paise : room.base_rent_paise,
          });
        } else {
          const thing = room.rent_basis === 'per_desk' ? 'Desk' : 'Bed';
          for (const bed of sortNatural(room.beds || [], 'label')) {
            if (bed.status === 'occupied' || bed.tenant) continue;
            out.push({
              key: `bed:${bed.public_id}`, roomId: room.public_id, bedId: bed.public_id, room, place,
              label: `${unitWord(room)} ${room.name}, ${thing} ${bed.label}`,
              rentPaise: bed.effective_rent_paise != null ? bed.effective_rent_paise : (bed.rent_paise != null ? bed.rent_paise : room.base_rent_paise),
            });
          }
        }
      }
    }
  }
  return out;
}

export default function Assign() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const refresh = useRefreshMoney();
  const { propertiesQuery, selected, propertyId, isAll, structureQuery } = useSelectedProperty();
  const today = todayIst();

  const configQuery = useQuery({ queryKey: ['config', propertyId], queryFn: () => getConfig(propertyId), enabled: Boolean(propertyId) });
  // A list answers at most 100 at a time (Brick S1), so the picker reads the pages one after the other (up to 1,000 tenants).
  const tenantsQuery = useQuery({
    queryKey: ['tenants', { pick: true }],
    queryFn: async () => {
      let tenants = [];
      let before;
      for (let page = 0; page < 10; page += 1) {
        const res = await listTenants({ status: 'active', limit: 100, before });
        tenants = tenants.concat(res.tenants);
        if (!res.next_cursor) break;
        before = res.next_cursor;
      }
      return { tenants };
    },
  });
  const config = configQuery.data ? configQuery.data.config : null;

  const units = useMemo(() => (structureQuery.data ? freeUnits(structureQuery.data) : []), [structureQuery.data]);
  const wantedUnit = params.get('bed') ? `bed:${params.get('bed')}` : params.get('room') ? `room:${params.get('room')}` : '';

  const [tenantId, setTenantId] = useState(params.get('tenant') || '');
  const [unitKey, setUnitKey] = useState(wantedUnit);
  const [start, setStart] = useState(today);
  const [rent, setRent] = useState('');
  const [deposit, setDeposit] = useState('');
  // No fixed due day: it starts empty, or with the day the owner suggested in the rate card, and every tenant can have their own.
  const [dueDay, setDueDay] = useState('');
  const [depositTouched, setDepositTouched] = useState(false);
  const [proration, setProration] = useState(true);
  const [gstOn, setGstOn] = useState(false);
  const [gstBps, setGstBps] = useState(1800);
  const [escOn, setEscOn] = useState(false);
  const [escPct, setEscPct] = useState('5');
  const [escCycle, setEscCycle] = useState('12');
  const [people, setPeople] = useState([]);
  const [extras, setExtras] = useState([]);
  const [errors, setErrors] = useState({});
  const [notice, setNotice] = useState(null);

  const unit = units.find((u) => u.key === unitKey) || null;

  // The rate card of this property, worked out by the server for this unit or bed: the deposit, the suggested due day and the monthly
  // extras. Everything it fills in stays editable below, and nothing is filled in that the owner has not set.
  const defaultsQuery = useQuery({
    queryKey: ['tenancyDefaults', unit ? unit.roomId : null, unit ? unit.bedId : null],
    queryFn: () => getTenancyDefaults(unit.bedId ? { bed_id: unit.bedId } : { room_id: unit.roomId }),
    enabled: Boolean(unit),
  });
  const defaults = defaultsQuery.data || null;
  useEffect(() => {
    if (!unit || !defaults) return;
    setDeposit(defaults.deposit_expected_paise != null ? paiseToInput(defaults.deposit_expected_paise) : '');
    setDepositTouched(false);
    setDueDay(defaults.due_day != null ? String(defaults.due_day) : '');
    setExtras(defaults.extras.map((x) => ({ name: x.name, amount: paiseToInput(x.amount_paise), prorate: x.prorate, fromCard: true })));
  }, [unit && unit.key, defaults]); // eslint-disable-line react-hooks/exhaustive-deps

  // Picking a unit fills the form from the unit and the property. Everything stays editable, and the switches show what will be saved.
  useEffect(() => {
    if (!unit || !config) return;
    setRent(paiseToInput(unit.rentPaise));
    const g = unit.room.gst;
    const on = g ? Boolean(g.enabled) : config.gst_enabled;
    setGstOn(on);
    setGstBps(on && g && g.rate_bps > 0 ? g.rate_bps : (config.gst_rate_bps > 0 ? config.gst_rate_bps : 1800));
    setProration(config.proration_enabled);
    setEscOn(config.escalation_enabled);
    if (config.escalation_enabled) {
      setEscPct(bpsToPct(config.escalation_pct_bps));
      setEscCycle(String(config.escalation_cycle_months));
    }
    setPeople([]);
  }, [unitKey, config, unit && unit.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const whole = unit ? isWholeUnit(unit.room) : false;
  const maxPeople = unit && whole ? Math.max(0, unit.room.capacity - 1) : 0;

  const rentParsed = parseRupees(rent, { label: 'rent' });
  useEffect(() => {
    if (depositTouched || !config || config.deposit_mode !== 'months' || !rentParsed.paise) return;
    setDeposit(paiseToInput(config.deposit_months * rentParsed.paise));
  }, [rent, depositTouched, config]); // eslint-disable-line react-hooks/exhaustive-deps
  const extrasParsed = extras.map((x) => ({ name: x.name.trim(), amount: parseRupees(x.amount, { label: 'amount' }), prorate: x.prorate }));
  const preview = rentParsed.paise && parseYmd(start)
    ? firstBill({
      start, today, rentPaise: rentParsed.paise, proration, gstOn, gstBps,
      extras: extrasParsed.filter((x) => x.name && x.amount.paise).map((x) => ({ name: x.name, amountPaise: x.amount.paise, prorate: x.prorate })),
    })
    : null;

  const depositParsed = deposit.trim() === '' ? { paise: 0 } : parseRupees(deposit, { allowZero: true, label: 'deposit' });
  const depositPreview = depositParsed.paise || 0;
  const dueDayValid = /^\d{1,2}$/.test(dueDay) && Number(dueDay) >= 1 && Number(dueDay) <= 28 ? Number(dueDay) : null;

  const mutation = useMutation({
    mutationFn: async (body) => {
      const created = await createTenancy(body);
      const failed = [];
      for (const p of people.filter((x) => x.trim())) {
        try { await addOccupant(created.tenancy.public_id, { name: p.trim() }); } catch (err) { failed.push(`${p.trim()}: ${err.message}`); }
      }
      return { created, failed };
    },
    onSuccess: async ({ created, failed }) => {
      await refresh();
      if (failed.length > 0) {
        setNotice({ tenant: created.tenancy.tenant.public_id, text: `The tenancy was created, but some people could not be added. ${failed.join(' ')}` });
        return;
      }
      navigate(`/tenants/${created.tenancy.tenant.public_id}`, { replace: true });
    },
    onError: (err) => setErrors({ form: err.message }),
  });

  const header = <PageHeader eyebrow={selected ? selected.name : undefined} title="Assign a unit" onBack={() => navigate(-1)} />;

  if (propertiesQuery.isPending || (propertyId && (structureQuery.isPending || configQuery.isPending))) return <AppShell nav={false}>{header}<ScreenSkeleton /></AppShell>;
  if (isAll) return <AppShell nav={false}>{header}<PropertyChooser title="Pick a property" text="A tenant is assigned to a unit of one property. Pick the property first." /></AppShell>;
  if (!selected) return <AppShell nav={false}>{header}<EmptyState title="No property open" text="Pick a property from the switcher." /></AppShell>;
  if (structureQuery.isError) return <AppShell nav={false}>{header}<ErrorState error={structureQuery.error} onRetry={() => structureQuery.refetch()} /></AppShell>;

  const tenants = tenantsQuery.data ? tenantsQuery.data.tenants : [];

  function submit(e) {
    e.preventDefault();
    const next = {};
    if (!tenantId) next.tenant = 'Pick the tenant.';
    if (!unit) next.unit = 'Pick the unit or bed.';
    if (!parseYmd(start)) next.start = 'Pick the move in date.';
    else if (start > addDaysYmd(today, 366)) next.start = 'The move in date can be at most a year ahead.';
    if (rentParsed.error) next.rent = rentParsed.error;
    const dep = deposit.trim() === '' ? { paise: 0 } : parseRupees(deposit, { allowZero: true, label: 'deposit' });
    if (dep.error) next.deposit = dep.error;
    const day = Number(dueDay);
    if (!/^\d{1,2}$/.test(dueDay) || day < 1 || day > 28) next.dueDay = 'Pick a day from 1 to 28.';
    let pctBps = null;
    if (escOn) {
      pctBps = pctToBps(escPct);
      if (pctBps === null || pctBps < 1 || pctBps > 5000) next.esc = 'Enter a percent from 0.01 to 50.';
      const cycle = Number(escCycle);
      if (!/^\d{1,2}$/.test(escCycle) || cycle < 1 || cycle > 60) next.esc = 'Months between increases: 1 to 60.';
    }
    for (const x of extrasParsed) {
      if (!x.name) next.extras = 'Give every extra a name.';
      else if (x.amount.error) next.extras = x.amount.error;
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    const body = {
      tenant_id: tenantId, start_date: start, rent_paise: rentParsed.paise, due_day: day,
      deposit_expected_paise: dep.paise, proration_enabled: proration, gst_enabled: gstOn, escalation_enabled: escOn,
    };
    if (unit.bedId) body.bed_id = unit.bedId; else body.room_id = unit.roomId;
    if (gstOn) body.gst_rate_bps = gstBps;
    if (escOn) { body.escalation_pct_bps = pctBps; body.escalation_cycle_months = Number(escCycle); }
    // Always the list as it stands, even an empty one: what you see is what is saved, the server adds nothing of its own.
    body.extras = extrasParsed.map((x) => ({ name: x.name, amount_paise: x.amount.paise, prorate: x.prorate }));
    mutation.mutate(body);
  }

  return (
    <AppShell nav={false}>
      {header}
      {units.length === 0 ? (
        <EmptyState icon="rooms" title="No free unit" text="Every unit of this property has a tenant, or there is no unit yet. Add a unit first." action={<Link to="/rooms/add" className="btn">Add a unit</Link>} />
      ) : (
        <form className="t2-form t2-wide" onSubmit={submit} noValidate>
          <div className="t2-col">
            <Card title="Who and where">
              <div className="stack">
                {errors.form ? <div className="inline-error" role="alert">{errors.form}</div> : null}
                {notice ? (
                  <div className="inline-error" role="alert">
                    {notice.text} <Link to={`/tenants/${notice.tenant}`}>Open the tenant</Link>
                  </div>
                ) : null}
                <Field label="Tenant" error={errors.tenant}>
                  {(p) => (
                    <select {...p} className="select" value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
                      <option value="">Pick a tenant</option>
                      {tenants.map((t) => <option key={t.public_id} value={t.public_id}>{t.name}{t.current_tenancy ? ` (${t.current_tenancy.unit.label})` : ''}</option>)}
                    </select>
                  )}
                </Field>
                <Link to="/tenants/new" className="tap-link">Add a new tenant first</Link>
                <Field label="Unit or bed" error={errors.unit}>
                  {(p) => (
                    <select {...p} className="select" value={unitKey} onChange={(e) => setUnitKey(e.target.value)}>
                      <option value="">Pick a free one</option>
                      {units.map((u) => <option key={u.key} value={u.key}>{u.label} ({u.place})</option>)}
                    </select>
                  )}
                </Field>
                <Field label="Move in date" error={errors.start} hint="A date in the past is fine: the bills since then are made at once." type="date" value={start} max={addDaysYmd(today, 366)} onChange={(e) => setStart(e.target.value)} />
              </div>
            </Card>

            <Card title="Rent and deposit">
              <div className="stack">
                <Field label={whole ? 'Agreed rent per month' : 'Agreed rent per month for this bed'} error={errors.rent}>
                  {(p) => (
                    <div className="prefixed"><span className="pre" aria-hidden="true">₹</span>
                      <input {...p} className="input" inputMode="decimal" value={rent} onChange={(e) => setRent(e.target.value)} autoComplete="off" /></div>
                  )}
                </Field>
                <Field label="Deposit expected (optional)" error={errors.deposit} hint={defaults && defaults.deposit_expected_paise != null ? 'Filled from your rate card. Change it for this tenant if needed.' : 'No deposit rule is set in your rate card. Type the deposit, or leave it empty.'}>
                  {(p) => (
                    <div className="prefixed"><span className="pre" aria-hidden="true">₹</span>
                      <input {...p} className="input" inputMode="decimal" value={deposit} onChange={(e) => { setDepositTouched(true); setDeposit(e.target.value); }} autoComplete="off" placeholder="0" /></div>
                  )}
                </Field>
                <Field label="Rent is due on day" error={errors.dueDay} hint={defaults && defaults.due_day != null ? `Suggested by your rate card: day ${defaults.due_day}. This tenant can pay on another day.` : 'Pick the day of the month this tenant pays, 1 to 28.'} inputMode="numeric" value={dueDay} onChange={(e) => setDueDay(e.target.value.replace(/\D/g, '').slice(0, 2))} autoComplete="off" />
              </div>
            </Card>

            <Card title="Bill settings for this tenant">
              <div className="stack">
                <Switch label="Part month rent by the day" hint="The first and last month are charged for the days lived only." checked={proration} onChange={setProration} />
                <Switch label="Charge GST" hint={gstOn ? `GST ${gstLabel(gstBps)} is added to every bill.` : 'No GST on the bills.'} checked={gstOn} onChange={setGstOn} />
                {gstOn ? (
                  <div className="chip-wrap" role="group" aria-label="GST rate">
                    {GST_RATES.map((r) => <button key={r} type="button" className="chip" aria-pressed={gstBps === r ? 'true' : 'false'} onClick={() => setGstBps(r)}>{gstLabel(r)}</button>)}
                  </div>
                ) : null}
                <Switch label="Yearly rent increase" hint="Raises the rent by a percent on a schedule." checked={escOn} onChange={setEscOn} />
                {escOn ? (
                  <div className="stack">
                    <Field label="Increase by (percent)" value={escPct} onChange={(e) => setEscPct(e.target.value)} inputMode="decimal" autoComplete="off" />
                    <Field label="Every how many months" value={escCycle} onChange={(e) => setEscCycle(e.target.value.replace(/\D/g, '').slice(0, 2))} inputMode="numeric" autoComplete="off" />
                    {errors.esc ? <span className="field-error" role="alert">{errors.esc}</span> : null}
                  </div>
                ) : null}
              </div>
            </Card>

            {whole && maxPeople > 0 ? (
              <Card title="People living here">
                <div className="stack">
                  <p className="muted" style={{ fontSize: 14 }}>Besides the tenant, up to {maxPeople} {maxPeople === 1 ? 'person' : 'people'} fit in this unit.</p>
                  {people.map((name, i) => (
                    <div className="inline-add" key={i}>
                      <input className="input" aria-label={`Person ${i + 1}`} value={name} placeholder="Name" maxLength={120} autoComplete="off"
                        onChange={(e) => setPeople((l) => l.map((v, j) => (j === i ? e.target.value : v)))} />
                      <Button variant="ghost" aria-label={`Remove person ${i + 1}`} onClick={() => setPeople((l) => l.filter((_, j) => j !== i))}><Icon name="x" size={18} /></Button>
                    </div>
                  ))}
                  {people.length < maxPeople ? <Button variant="ghost" onClick={() => setPeople((l) => [...l, ''])}><Icon name="plus" size={18} />Add a person</Button> : null}
                </div>
              </Card>
            ) : null}

            <Card title="Monthly extras">
              <div className="stack">
                {extras.length === 0 ? <p className="muted" style={{ fontSize: 14 }}>{defaults && defaults.extras.length > 0 ? 'You removed the monthly charges of your rate card for this tenant.' : 'Maintenance, food or parking, billed with the rent. Optional.'}</p> : null}
                {extras.map((x, i) => (
                  <div className="extra-box" key={i}>
                    {x.fromCard ? <span className="occ-chip gst" style={{ alignSelf: 'flex-start' }}>From your rate card</span> : null}
                    <Field label="Name" value={x.name} maxLength={80} autoComplete="off" onChange={(e) => setExtras((l) => l.map((v, j) => (j === i ? { ...v, name: e.target.value } : v)))} />
                    <Field label="Amount per month">
                      {(p) => (
                        <div className="prefixed"><span className="pre" aria-hidden="true">₹</span>
                          <input {...p} className="input" inputMode="decimal" value={x.amount} autoComplete="off" onChange={(e) => setExtras((l) => l.map((v, j) => (j === i ? { ...v, amount: e.target.value } : v)))} /></div>
                      )}
                    </Field>
                    <Switch label="Charge part months by the day" checked={x.prorate} onChange={(on) => setExtras((l) => l.map((v, j) => (j === i ? { ...v, prorate: on } : v)))} />
                    <Button variant="ghost" onClick={() => setExtras((l) => l.filter((_, j) => j !== i))}>Remove this extra</Button>
                  </div>
                ))}
                {errors.extras ? <span className="field-error" role="alert">{errors.extras}</span> : null}
                {extras.length < 10 ? <Button variant="ghost" onClick={() => setExtras((l) => [...l, { name: '', amount: '', prorate: true }])}><Icon name="plus" size={18} />Add an extra</Button> : null}
              </div>
            </Card>
          </div>

          <div className="t2-col">
            <Card title="First bill" className="t2-preview">
              {preview ? (
                <div className="stack">
                  <p className="muted" style={{ fontSize: 14 }}>
                    {formatMonth(`${start.slice(0, 7)}-01`)}
                    {preview.lines[0].partMonth ? `: ${preview.daysLeft} of ${preview.daysInMonth} days` : ': the whole month'}
                  </p>
                  {preview.lines.map((l, i) => (
                    <div className="list-row" key={`${l.label}-${i}`}>
                      <div className="grow">
                        <span className="t wrap-any">{l.label}</span>
                        <span className="s">{l.partMonth ? `${l.days} of ${l.daysInMonth} days` : 'Full month'}{l.gstPaise > 0 ? `, GST ${formatPaise(l.gstPaise)}` : ''}</span>
                      </div>
                      <span className="num amt">{formatPaise(l.totalPaise)}</span>
                    </div>
                  ))}
                  <div className="list-row">
                    <div className="grow"><span className="t">Total for the first month</span></div>
                    <span className="num amt">{formatPaise(preview.totalPaise)}</span>
                  </div>
                  {depositPreview > 0 ? (
                    <>
                      <div className="list-row">
                        <div className="grow"><span className="t">Deposit (one time)</span><span className="s">Collected once, not part of the rent</span></div>
                        <span className="num amt">{formatPaise(depositPreview)}</span>
                      </div>
                      <div className="list-row">
                        <div className="grow"><span className="t">Due now, with the deposit</span></div>
                        <span className="num amt">{formatPaise(preview.totalPaise + depositPreview)}</span>
                      </div>
                    </>
                  ) : null}
                  {dueDayValid ? <p className="muted" style={{ fontSize: 14 }}>From next month it is {formatPaise(preview.fullMonthPaise)} every month, due on day {dueDayValid}.</p> : null}
                  {preview.moreMonths > 0 ? (
                    <p className="inline-note" role="note">
                      Back entry: {preview.moreMonths} more {preview.moreMonths === 1 ? 'month' : 'months'} up to now, {formatPaise(preview.fullMonthPaise)} each. All bills together: {formatPaise(preview.grandTotalPaise)}.
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="muted">Pick a unit and fill in the rent to see the first bill.</p>
              )}
            </Card>
            <Button type="submit" block disabled={mutation.isPending}>
              {mutation.isPending ? 'Saving' : 'Assign the unit'}
              {mutation.isPending ? null : <Icon name="check" size={20} />}
            </Button>
          </div>
        </form>
      )}
    </AppShell>
  );
}
