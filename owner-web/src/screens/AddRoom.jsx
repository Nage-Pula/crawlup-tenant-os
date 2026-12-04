import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { sortFloors } from '../lib/naturalSort.js';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { addRoom, getConfig, getSharingRents, listMeterGroups, listRecurring, updateRoom } from '../api/properties.js';
import { isRateCardType } from '../lib/rateCard.js';
import { Link } from 'react-router-dom';
import Switch from '../components/Switch.jsx';
import { useAuth } from '../state/AuthContext.jsx';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { formatPaise, paiseToInput, rupeesToPaise } from '../lib/money.js';
import { FURNISHING_LABEL, flatDetailsText } from '../lib/terms.js';
import { DEFAULT_GST_BPS, GST_RATES, UNIT_GST_CHOICES, gstAmountPaise, gstLabel, resolvedUnitGst, unitGstFields } from '../lib/propertyConfig.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Chip from '../components/Chip.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';
import ChipRow from '../components/ChipRow.jsx';
import PropertyChooser from '../components/PropertyChooser.jsx';

const SHARING = [
  { type: 'single', capacity: 1, label: 'Single (1)' },
  { type: 'double', capacity: 2, label: 'Double (2)' },
  { type: 'triple', capacity: 3, label: 'Triple (3)' },
  { type: 'four', capacity: 4, label: 'Four (4)' },
];

const BHK_CHOICES = ['1RK', '1BHK', '2BHK', '3BHK', '4BHK'];
const MAX_OCCUPANTS = 20;
const MAX_DESKS = 100;
const BHK_PATTERN = /^[A-Za-z0-9 .+]{1,20}$/;
const RESIDENTIAL_FURNISHING = ['unfurnished', 'semi_furnished', 'fully_furnished'];

// The kinds a property may hold come from the server (allowed_units on the property), never from a copy of the rule here.
// word: how one unit is called in labels. bhk: flats and houses only.
const KIND_INFO = {
  room: (u) => (u.rent_bases[0] === 'per_desk' ? { label: 'Desk hall', word: 'desk hall' } : { label: 'Beds in a room', word: 'room' }),
  flat: () => ({ label: 'Whole flat', word: 'flat' }),
  house: () => ({ label: 'Whole house', word: 'house' }),
  shop: () => ({ label: 'Shop', word: 'shop' }),
  office: () => ({ label: 'Office', word: 'office' }),
  cabin: () => ({ label: 'Cabin', word: 'cabin' }),
};

const BASIS_LABEL = {
  per_shop: 'Fixed rent for the shop',
  per_office: 'Fixed rent for the office',
  per_flat: 'Fixed rent for the flat',
  per_house: 'Fixed rent for the house',
  per_sqft: 'Rent per sq ft',
};

function kindsOf(property) {
  return (property?.allowed_units ?? []).map((u) => {
    const info = (KIND_INFO[u.unit_category] || (() => ({ label: u.unit_category, word: u.unit_category })))(u);
    return { category: u.unit_category, bases: u.rent_bases, hasBeds: u.has_beds, ...info };
  });
}

function previewLabels(capacity, style) {
  return Array.from({ length: capacity }, (_, i) => (style === 'numeric' ? String(i + 1) : String.fromCharCode(65 + i)));
}

export default function AddRoom() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { propertiesQuery, selected, propertyId, isAll, structureQuery, terms } = useSelectedProperty();
  // /rooms/:id/edit uses this same form, filled in. The category (kind of unit) and the floor are shown but not changed here.
  const { id: editId } = useParams();
  const editing = Boolean(editId);
  const editRoom = editing
    ? (structureQuery.data?.buildings ?? []).flatMap((b) => (b.floors ?? []).flatMap((f) => (f.rooms ?? []).map((r) => ({ ...r, floorLabel: f.label, floorPublicId: f.public_id, buildingName: b.name })))).find((r) => r.public_id === editId) || null
    : null;
  const [seeded, setSeeded] = useState(false);

  const meterQuery = useQuery({
    queryKey: ['meterGroups', propertyId],
    queryFn: () => listMeterGroups(propertyId),
    enabled: Boolean(propertyId),
  });

  // The property's own GST switch, so the form can say what "Use property setting" means and show the bill preview.
  const configQuery = useQuery({
    queryKey: ['config', propertyId],
    queryFn: () => getConfig(propertyId),
    enabled: Boolean(propertyId),
  });
  // The rate card of a PG or hostel (Brick D1): the rent per bed of each sharing type, and the extras a tenant will start with.
  const { user } = useAuth();
  const ownerRole = Boolean(user && user.role === 'owner');
  const pgLike = Boolean(selected && isRateCardType(selected.type));
  const sharingQuery = useQuery({ queryKey: ['sharingRents', propertyId], queryFn: () => getSharingRents(propertyId), enabled: Boolean(propertyId) && pgLike });
  const recurringQuery = useQuery({ queryKey: ['recurring', propertyId], queryFn: () => listRecurring(propertyId), enabled: Boolean(propertyId) && pgLike });
  const [overrideRent, setOverrideRent] = useState(false);
  const propertyGst = configQuery.data ? configQuery.data.config : undefined;
  const [gstChoice, setGstChoice] = useState('inherit');
  const [gstRate, setGstRate] = useState(null);
  const unitRate = gstRate || (propertyGst && propertyGst.gst_rate_bps > 0 ? propertyGst.gst_rate_bps : DEFAULT_GST_BPS);
  const resolvedGst = resolvedUnitGst(gstChoice, unitRate, propertyGst);

  // What can be added is whatever the backend allows for this property type. One kind means no choice to show.
  const kinds = kindsOf(selected);
  const [chosenCategory, setChosenCategory] = useState(null);
  const [chosenBasis, setChosenBasis] = useState(null);
  const kind = kinds.find((k) => k.category === (editRoom ? editRoom.unit_category : chosenCategory)) || kinds[0] || { category: 'room', bases: ['per_bed'], hasBeds: true, label: 'Beds in a room', word: 'room' };
  const basis = kind.bases.includes(chosenBasis) ? chosenBasis : editRoom && kind.bases.includes(editRoom.rent_basis) ? editRoom.rent_basis : kind.bases[0];
  const hasBeds = kind.hasBeds;
  const isWhole = !hasBeds;
  const hasBhk = kind.category === 'flat' || kind.category === 'house';
  const isDesks = basis === 'per_desk';
  const isSqft = basis === 'per_sqft';
  const unitWord = kind.word;

  const [name, setName] = useState('');
  const [searchParams] = useSearchParams();
  const [floorId, setFloorId] = useState(searchParams.get('floor') || '');
  const [sharing, setSharing] = useState(SHARING[1]);
  const [rent, setRent] = useState('');
  const [meterGroupId, setMeterGroupId] = useState('');
  const [labelStyle, setLabelStyle] = useState('alpha');
  const [bhkChoice, setBhkChoice] = useState('');
  const [bhkOther, setBhkOther] = useState('');
  const [area, setArea] = useState('');
  const [furnishing, setFurnishing] = useState('');
  const [occupants, setOccupants] = useState(1);
  const [desks, setDesks] = useState('4');
  const [errors, setErrors] = useState({});

  // Back to the list on the floor the unit lives on, so the list does not jump to the first floor.
  const backTo = (fid) => { const f = fid || searchParams.get('floor'); return f ? `/rooms?floor=${f}` : '/rooms'; };

  const mutation = useMutation({
    mutationFn: ({ floor, body }) => (editing ? updateRoom(editId, body) : addRoom(floor, body)),
    onSuccess: async (_res, vars) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['structure', propertyId] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['properties'] }),
      ]);
      navigate(backTo(vars && vars.floor ? vars.floor : editRoom && editRoom.floorPublicId));
    },
  });

  // Edit mode: fill the form from the unit once, when the structure has loaded.
  useEffect(() => {
    if (!editRoom || seeded) return;
    setSeeded(true);
    setName(editRoom.name);
    setRent(paiseToInput(editRoom.base_rent_paise));
    setMeterGroupId(editRoom.meter_group_public_id || '');
    if (editRoom.gst && editRoom.gst.source === 'unit') {
      setGstChoice(editRoom.gst.enabled ? 'on' : 'off');
      if (editRoom.gst.enabled) setGstRate(editRoom.gst.rate_bps);
    }
    if (editRoom.bhk) {
      if (BHK_CHOICES.includes(editRoom.bhk)) setBhkChoice(editRoom.bhk);
      else { setBhkChoice('OTHER'); setBhkOther(editRoom.bhk); }
    }
    if (editRoom.area_sqft != null) setArea(String(editRoom.area_sqft));
    if (editRoom.furnishing) setFurnishing(editRoom.furnishing);
    setOccupants(editRoom.capacity || 1);
  }, [editRoom, seeded]);

  const header = <PageHeader eyebrow={selected ? selected.name : undefined} title={editing ? 'Edit unit' : terms.add} onBack={() => navigate(backTo(editRoom && editRoom.floorPublicId))} />;

  if (propertiesQuery.isPending || (propertyId && structureQuery.isPending)) {
    return (
      <AppShell nav={false}>
        {header}
        <ScreenSkeleton />
      </AppShell>
    );
  }

  if (propertiesQuery.isError || structureQuery.isError) {
    const q = propertiesQuery.isError ? propertiesQuery : structureQuery;
    return (
      <AppShell nav={false}>
        {header}
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </AppShell>
    );
  }

  if (isAll) {
    return (
      <AppShell nav={false}>
        {header}
        <PropertyChooser title="Pick a property" text="A unit is added to one property. Pick the property first." />
      </AppShell>
    );
  }

  if (!selected) {
    return (
      <AppShell nav={false}>
        {header}
        <EmptyState title="No property open" text="Pick a property from the switcher on the Home screen first." action={<Button onClick={() => navigate('/home')}>Go to Home</Button>} />
      </AppShell>
    );
  }

  if (editing && !editRoom) {
    return (
      <AppShell nav={false}>
        {header}
        <EmptyState title="Unit not found" text="It may have been deleted, or it belongs to another property. Open the list and try again." action={<Button onClick={() => navigate(backTo())}>Back to the list</Button>} />
      </AppShell>
    );
  }

  const floorOptions = [];
  for (const b of structureQuery.data?.buildings ?? []) {
    for (const f of sortFloors(b.floors ?? [])) {
      floorOptions.push({ id: f.public_id, label: (structureQuery.data.buildings.length > 1 ? `${b.name}: ` : '') + f.label });
    }
  }

  if (floorOptions.length === 0) {
    return (
      <AppShell nav={false}>
        {header}
        <EmptyState
          icon="building"
          title="Add a floor first"
          text={terms.needFloor}
          action={<Button onClick={() => navigate('/rooms')}>{terms.goTo}</Button>}
        />
      </AppShell>
    );
  }

  const activeFloor = floorId || floorOptions[0].id;
  const meterGroups = meterQuery.data?.meter_groups ?? [];
  const deskCount = /^\d+$/.test(desks.trim()) ? Number(desks.trim()) : null;
  const bedCount = isDesks ? Math.min(deskCount || 0, 12) : sharing.capacity;
  const beds = previewLabels(bedCount, labelStyle);

  // Smart fill: a PG or hostel bed room takes its rent from the rate card, until the owner overrides it for this room.
  const smart = pgLike && hasBeds && !isDesks && !editing;
  const cardRent = smart && sharingQuery.data ? (sharingQuery.data.sharing_rents.find((r) => r.sharing_type === sharing.type) || {}).rent_paise ?? null : null;
  const rentFromCard = smart && cardRent !== null && !overrideRent;
  const cardConfig = configQuery.data ? configQuery.data.config : null;
  const cardExtras = recurringQuery.data ? recurringQuery.data.recurring_charges.filter((x) => x.basis === 'per_bed') : [];

  const bhk = bhkChoice === 'OTHER' ? bhkOther.trim().toUpperCase() : bhkChoice;
  const areaNumber = /^\d+$/.test(area.trim()) ? Number(area.trim()) : null;
  const rentPreview = rentFromCard ? { paise: cardRent } : rupeesToPaise(rent);
  const monthlyPreview = isSqft && rentPreview.paise !== undefined && areaNumber !== null && Number.isSafeInteger(rentPreview.paise * areaNumber)
    ? rentPreview.paise * areaNumber
    : null;
  // Rent plus GST equals total, shown only when GST resolves to on for this unit. Per sq ft units use the monthly total.
  const previewBase = isWhole && isSqft ? monthlyPreview : rentPreview.paise;
  const gstPreview = resolvedGst && Number.isInteger(previewBase) && previewBase > 0
    ? { rate: resolvedGst.rate_bps, gst: gstAmountPaise(previewBase, resolvedGst.rate_bps), base: previewBase }
    : null;
  const gstLine = gstPreview ? (
    <p className="gst-line" aria-label="Rent plus GST">
      {formatPaise(gstPreview.base)} + GST {gstLabel(gstPreview.rate)} {formatPaise(gstPreview.gst)} = <strong className="num">{formatPaise(gstPreview.base + gstPreview.gst)}</strong>
    </p>
  ) : null;
  const gstHint = gstChoice === 'on'
    ? 'GST is added to the rent of this unit in new bills, whatever the property says.'
    : gstChoice === 'off'
      ? 'No GST on this unit in new bills, whatever the property says.'
      : propertyGst && propertyGst.gst_enabled
        ? `Follows Property settings: GST ${gstLabel(propertyGst.gst_rate_bps)} is on for this property.`
        : 'Follows Property settings: GST is off for this property.';
  const furnishingOptions = Object.entries(FURNISHING_LABEL).filter(([value]) => hasBhk ? RESIDENTIAL_FURNISHING.includes(value) : true);

  function submit(e) {
    e.preventDefault();
    const next = {};
    if (!name.trim()) next.name = hasBeds ? 'Enter a room name or number.' : `Enter a ${unitWord} number or name.`;
    const parsed = rentFromCard ? { paise: cardRent } : rupeesToPaise(rent);
    if (parsed.error) next.rent = parsed.error;

    if (isWhole) {
      if (hasBhk && bhkChoice === 'OTHER') {
        if (!bhkOther.trim()) next.bhk = 'Enter the BHK, for example 5 BHK.';
        else if (!BHK_PATTERN.test(bhkOther.trim())) next.bhk = 'Use letters, digits, spaces, dot or plus, up to 20 characters.';
      }
      if (area.trim() !== '' && (areaNumber === null || areaNumber < 1 || areaNumber > 100000)) {
        next.area = 'Area must be a whole number from 1 to 100000.';
      } else if (isSqft && area.trim() === '') {
        next.area = 'Enter the area in sq ft. The rent is charged per sq ft.';
      }
    }
    if (isDesks && (deskCount === null || deskCount < 1 || deskCount > MAX_DESKS)) {
      next.desks = `Enter a number of desks from 1 to ${MAX_DESKS}.`;
    }

    setErrors(next);
    if (Object.keys(next).length > 0) return;

    if (editing) {
      const orig = editRoom;
      const body = {};
      if (name.trim() !== orig.name) body.name = name.trim();
      if (parsed.paise !== orig.base_rent_paise) body.base_rent_paise = parsed.paise;
      if ((meterGroupId || null) !== (orig.meter_group_public_id || null)) body.meter_group_id = meterGroupId || null;
      if (basis !== orig.rent_basis) body.rent_basis = basis;
      const origChoice = orig.gst && orig.gst.source === 'unit' ? (orig.gst.enabled ? 'on' : 'off') : 'inherit';
      const origRate = orig.gst && orig.gst.source === 'unit' && orig.gst.enabled ? orig.gst.rate_bps : null;
      if (gstChoice !== origChoice || (gstChoice === 'on' && unitRate !== origRate)) {
        Object.assign(body, gstChoice === 'inherit' ? { gst_override: null } : unitGstFields(gstChoice, unitRate));
      }
      if (isWhole) {
        if (occupants !== orig.capacity) body.capacity = occupants;
        if (hasBhk && (bhk || null) !== (orig.bhk || null)) body.bhk = bhk || null;
        if ((areaNumber ?? null) !== (orig.area_sqft ?? null)) body.area_sqft = areaNumber;
        if ((furnishing || null) !== (orig.furnishing || null)) body.furnishing = furnishing || null;
      }
      if (Object.keys(body).length === 0) {
        navigate(backTo(editRoom && editRoom.floorPublicId));
        return;
      }
      mutation.mutate({ floor: null, body });
      return;
    }

    const common = {
      name: name.trim(),
      base_rent_paise: parsed.paise,
      ...(meterGroupId ? { meter_group_id: meterGroupId } : {}),
    };
    const kindFields = { unit_category: kind.category, rent_basis: basis, ...unitGstFields(gstChoice, unitRate) };
    let body;
    if (isWhole) {
      body = {
        ...common,
        ...kindFields,
        capacity: occupants,
        ...(hasBhk && bhk ? { bhk } : {}),
        ...(areaNumber !== null ? { area_sqft: areaNumber } : {}),
        ...(furnishing ? { furnishing } : {}),
      };
    } else if (isDesks) {
      body = { ...common, ...kindFields, capacity: deskCount, bedLabelStyle: labelStyle, autoCreateBeds: true };
    } else {
      body = { ...common, ...kindFields, sharing_type: sharing.type, capacity: sharing.capacity, bedLabelStyle: labelStyle, autoCreateBeds: true };
      // From the rate card: the server fills the rent (and the beds from the sharing type), so what you saw is what it saves.
      if (rentFromCard) { delete body.base_rent_paise; delete body.capacity; }
    }
    mutation.mutate({ floor: activeFloor, body });
  }

  const submitLabel = editing ? 'Save changes' : hasBeds ? (isDesks ? 'Save desk hall' : 'Save room') : `Save ${unitWord}`;
  const pendingLabel = editing ? 'Saving' : hasBeds ? (isDesks ? 'Adding desk hall' : 'Adding room') : `Adding ${unitWord}`;
  const rentLabel = isDesks ? 'Rent per desk, per month' : hasBeds ? 'Rent per bed, per month'
    : `${BASIS_LABEL[basis] || `Monthly rent for the whole ${unitWord}`}, per month`;

  const sharingChips = (
    <div className="field">
      <span className="label" id="sharing-label">Sharing type</span>
      <ChipRow className="fill" role="group" aria-labelledby="sharing-label">
        {SHARING.map((s) => (
          <Chip key={s.type} active={sharing.type === s.type} onClick={() => setSharing(s)}>{s.label}</Chip>
        ))}
      </ChipRow>
      <span className="hint">{sharing.label.replace(/ \(\d\)$/, '')} sharing creates {sharing.capacity} {sharing.capacity === 1 ? 'bed' : 'beds'}.</span>
    </div>
  );

  return (
    <AppShell nav={false}>
      {header}
      <form className="addroom-form" onSubmit={submit} noValidate>
        <div className="addroom-main">
        {mutation.error ? <div className="inline-error" role="alert">{mutation.error.message}</div> : null}

        <Card className="ar-fields">
          <div className="stack" style={{ gap: 16 }}>
            {!editing && kinds.length === 2 ? (
              <div className="field">
                <span className="label" id="kind-label">What are you adding?</span>
                <div className="segmented" role="group" aria-labelledby="kind-label">
                  {kinds.map((k) => (
                    <button key={k.category} type="button" aria-pressed={k.category === kind.category} onClick={() => { setChosenCategory(k.category); setChosenBasis(null); }}>{k.label}</button>
                  ))}
                </div>
              </div>
            ) : null}
            {!editing && kinds.length > 2 ? (
              <Field label="What are you adding?">
                {(p) => (
                  <select {...p} className="select" value={kind.category} onChange={(e) => { setChosenCategory(e.target.value); setChosenBasis(null); }}>
                    {kinds.map((k) => (
                      <option key={k.category} value={k.category}>{k.label}</option>
                    ))}
                  </select>
                )}
              </Field>
            ) : null}

            {smart ? sharingChips : null}

            <Field
              label={hasBeds ? (isDesks ? 'Desk hall name' : 'Room name') : `${unitWord.charAt(0).toUpperCase()}${unitWord.slice(1)} number or name`}
              error={errors.name}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              placeholder={hasBeds ? (isDesks ? 'Open desks' : '101') : kind.category === 'flat' ? '301' : kind.category === 'shop' ? 'Shop 1' : '101'}
            />

            {editing ? (
              <p className="muted" style={{ fontSize: 14 }}>On {editRoom.buildingName && (structureQuery.data?.buildings ?? []).length > 1 ? `${editRoom.buildingName}, ` : ''}floor {editRoom.floorLabel}. A unit stays on its floor.</p>
            ) : (
            <Field label="Floor">
              {(p) => (
                <select {...p} className="select" value={activeFloor} onChange={(e) => setFloorId(e.target.value)}>
                  {floorOptions.map((f) => (
                    <option key={f.id} value={f.id}>{f.label}</option>
                  ))}
                </select>
              )}
            </Field>
            )}

            {isWhole ? (
              <>
                {hasBhk ? (
                  <Field label="BHK (optional)" error={errors.bhk}>
                    {(p) => (
                      <select {...p} className="select" value={bhkChoice} onChange={(e) => setBhkChoice(e.target.value)}>
                        <option value="">Not set</option>
                        {BHK_CHOICES.map((b) => (
                          <option key={b} value={b}>{b}</option>
                        ))}
                        <option value="OTHER">Other</option>
                      </select>
                    )}
                  </Field>
                ) : null}
                {hasBhk && bhkChoice === 'OTHER' ? (
                  <Field label="Other BHK" value={bhkOther} onChange={(e) => setBhkOther(e.target.value)} maxLength={20} autoComplete="off" placeholder="5 BHK" />
                ) : null}

                <Field label={isSqft ? 'Area in sq ft' : 'Area in sq ft (optional)'} error={errors.area} hint="Whole number">
                  {(p) => (
                    <input
                      {...p}
                      className="input"
                      type="text"
                      inputMode="numeric"
                      value={area}
                      onChange={(e) => setArea(e.target.value.replace(/\D/g, ''))}
                      autoComplete="off"
                      placeholder="1050"
                    />
                  )}
                </Field>

                <Field label="Furnishing (optional)">
                  {(p) => (
                    <select {...p} className="select" value={furnishing} onChange={(e) => setFurnishing(e.target.value)}>
                      <option value="">Not set</option>
                      {furnishingOptions.map(([value, label]) => (
                        <option key={value} value={value}>{label}</option>
                      ))}
                    </select>
                  )}
                </Field>

                {kind.bases.length > 1 ? (
                  <Field label="How is the rent charged?">
                    {(p) => (
                      <select {...p} className="select" value={basis} onChange={(e) => setChosenBasis(e.target.value)}>
                        {kind.bases.map((b) => (
                          <option key={b} value={b}>{b === 'per_sqft' ? 'Per sq ft' : `Fixed for the ${unitWord}`}</option>
                        ))}
                      </select>
                    )}
                  </Field>
                ) : null}

                <Field label={rentLabel} error={errors.rent} hint="Whole rupees only">
                  {(p) => (
                    <div className="prefixed">
                      <span className="pre" aria-hidden="true">₹</span>
                      <input
                        {...p}
                        className="input"
                        type="text"
                        inputMode="numeric"
                        value={rent}
                        onChange={(e) => setRent(e.target.value)}
                        autoComplete="off"
                        placeholder={isSqft ? '95' : '18000'}
                      />
                    </div>
                  )}
                </Field>

                <div className="field">
                  <span className="label" id="occupants-label">Maximum occupants</span>
                  <div className="stepper" role="group" aria-labelledby="occupants-label">
                    <button type="button" aria-label="Fewer occupants" disabled={occupants <= 1} onClick={() => setOccupants((n) => Math.max(1, n - 1))}>-</button>
                    <span className="num" aria-live="polite">{occupants}</span>
                    <button type="button" aria-label="More occupants" disabled={occupants >= MAX_OCCUPANTS} onClick={() => setOccupants((n) => Math.min(MAX_OCCUPANTS, n + 1))}>+</button>
                  </div>
                </div>
              </>
            ) : (
              <>
                {editing ? (
                  <p className="muted" style={{ fontSize: 14 }}>{isDesks ? `${editRoom.capacity} desks` : `${editRoom.capacity} ${editRoom.capacity === 1 ? 'bed' : 'beds'}`}. Beds and desks are not added or removed here.</p>
                ) : isDesks ? (
                  <Field label="Number of desks" error={errors.desks} hint={`1 to ${MAX_DESKS}`}>
                    {(p) => (
                      <input
                        {...p}
                        className="input"
                        type="text"
                        inputMode="numeric"
                        value={desks}
                        onChange={(e) => setDesks(e.target.value.replace(/\D/g, ''))}
                        autoComplete="off"
                        placeholder="4"
                      />
                    )}
                  </Field>
                ) : (smart ? null : sharingChips)}

                <Field label={rentLabel} error={errors.rent} hint={rentFromCard ? 'Filled from your rate card' : 'Whole rupees only'}>
                  {(p) => (
                    <div className="prefixed">
                      <span className="pre" aria-hidden="true">₹</span>
                      <input
                        {...p}
                        className="input"
                        type="text"
                        inputMode="numeric"
                        value={rentFromCard ? paiseToInput(cardRent) : rent}
                        disabled={rentFromCard}
                        onChange={(e) => setRent(e.target.value)}
                        autoComplete="off"
                        placeholder={isDesks ? '6500' : '9000'}
                      />
                    </div>
                  )}
                </Field>
                {smart && cardRent !== null ? (
                  <Switch label="Override rent for this room" hint="Type a different rent for this room only. The rate card stays as it is." checked={overrideRent} onChange={(on) => { setOverrideRent(on); if (on) setRent(paiseToInput(cardRent)); }} />
                ) : null}
                {smart && cardRent === null && sharingQuery.data ? (
                  <div className="stack" style={{ gap: 4 }}>
                    <p className="inline-note" role="note">
                      No rent is set for {sharing.label.replace(/ \(\d\)$/, '').toLowerCase()} sharing yet. Type a rent for this room{ownerRole ? ', or set it once so every such room is filled in.' : '. The owner can set it once in the Rate card.'}
                    </p>
                    {ownerRole ? <Link to="/properties/settings?tab=rate-card" className="tap-link link-pad">Open the Rate card</Link> : null}
                  </div>
                ) : null}
              </>
            )}

            {hasBeds && !isDesks ? null : (
            <div className="field">
              <span className="label" id="gst-label">Charge GST on this unit</span>
              <div className="segmented gst-seg" role="group" aria-labelledby="gst-label">
                {UNIT_GST_CHOICES.map((c) => (
                  <button key={c.key} type="button" aria-pressed={gstChoice === c.key} onClick={() => setGstChoice(c.key)}>{c.label}</button>
                ))}
              </div>
              <span className="muted" style={{ fontSize: 14 }}>{gstHint} It applies to new bills only.</span>
              {gstChoice === 'on' ? (
                <div className="chip-wrap" role="group" aria-label="GST rate for this unit">
                  {GST_RATES.map((r) => (
                    <button key={r} type="button" className="chip" aria-pressed={unitRate === r ? 'true' : 'false'} onClick={() => setGstRate(r)}>{gstLabel(r)}</button>
                  ))}
                </div>
              ) : null}
            </div>
            )}

            <Field label="Meter group (optional)">
              {(p) => (
                <select {...p} className="select" value={meterGroupId} onChange={(e) => setMeterGroupId(e.target.value)}>
                  <option value="">None</option>
                  {meterGroups.map((g) => (
                    <option key={g.public_id} value={g.public_id}>{g.name}</option>
                  ))}
                </select>
              )}
            </Field>
            {meterQuery.isError ? <p className="field-error">Could not load meter groups. You can still save.</p> : null}
          </div>
        </Card>

        <Button type="submit" block className="ar-submit" disabled={mutation.isPending}>
          {mutation.isPending ? pendingLabel : submitLabel}
          {mutation.isPending ? null : <Icon name="check" size={20} />}
        </Button>
        </div>

        {isWhole ? (
          <Card title={`Whole ${unitWord}, one lease`} className="ar-preview flat-preview">
            <div className="stack">
              <p style={{ fontWeight: 600 }}>{flatDetailsText({ bhk: hasBhk ? bhk : '', area_sqft: areaNumber, furnishing })}</p>
              <p>
                <span className="num big-rent">{rentPreview.paise !== undefined ? formatPaise(rentPreview.paise) : '₹ -'}</span>
                <span className="muted">{isSqft ? ' / sq ft / month' : ' / month'}</span>
              </p>
              {gstLine}
              {monthlyPreview !== null ? (
                <p className="muted" style={{ fontSize: 14 }}>About {formatPaise(monthlyPreview)} a month for {areaNumber} sq ft.</p>
              ) : null}
              <p className="muted" style={{ fontSize: 14 }}>Up to {occupants} {occupants === 1 ? 'occupant' : 'occupants'}.</p>
              <p className="hint">One rent and one lease for the whole {unitWord}. No beds are created.</p>
            </div>
          </Card>
        ) : editing ? null : (
          <Card title={isDesks ? 'Desks created automatically' : 'Beds created automatically'} className="ar-preview">
            <div className="stack">
              <div className="segmented" role="group" aria-label="Bed labels">
                <button type="button" aria-pressed={labelStyle === 'alpha'} onClick={() => setLabelStyle('alpha')}>A, B, C</button>
                <button type="button" aria-pressed={labelStyle === 'numeric'} onClick={() => setLabelStyle('numeric')}>1, 2, 3</button>
              </div>
              <div className="bed-list" aria-label="Beds that will be created">
                {beds.map((b) => (
                  <span key={b} className="bed vacant preview">
                    <span className="bs">{b}</span>
                  </span>
                ))}
              </div>
              {gstLine}
              <p className="hint">{isDesks ? 'New desks start as vacant. You can rename or add desks later.' : 'New beds start as vacant. You can rename or add beds later.'}</p>
              {smart ? (
                <div className="ar-card" aria-label="From your rate card">
                  <span className="group-label">From your rate card</span>
                  <dl className="kv rc-kv">
                    <div><dt>Rent per bed</dt><dd className="num">{cardRent !== null ? formatPaise(cardRent) : <span className="muted">Not set yet</span>}</dd></div>
                    {cardConfig && cardConfig.deposit_mode ? (
                      <div><dt>Deposit for a tenant</dt><dd className="num">{cardConfig.deposit_mode === 'fixed' ? formatPaise(cardConfig.deposit_fixed_paise) : cardRent !== null ? `${formatPaise(cardConfig.deposit_months * cardRent)} (${cardConfig.deposit_months} ${cardConfig.deposit_months === 1 ? 'month' : 'months'})` : `${cardConfig.deposit_months} ${cardConfig.deposit_months === 1 ? 'month' : 'months'} of rent`}</dd></div>
                    ) : null}
                    {cardConfig && cardConfig.due_day_default ? <div><dt>Due date</dt><dd>Day {cardConfig.due_day_default}</dd></div> : null}
                    {cardExtras.length > 0 ? <div><dt>Monthly extras per bed</dt><dd className="num">{formatPaise(cardExtras.reduce((n, x) => n + x.amount_paise, 0))} ({cardExtras.map((x) => x.name).join(' + ')})</dd></div> : null}
                  </dl>
                  <p className="hint">Change the rent for one bed later if needed.</p>
                </div>
              ) : null}
            </div>
          </Card>
        )}
      </form>
    </AppShell>
  );
}
