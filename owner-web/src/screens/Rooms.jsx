import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { addBuilding, addFloor, deleteBuilding, deleteFloor, deleteRoom, updateBed, updateBuilding, updateFloor, updateRoom } from '../api/properties.js';
import { ActionSheet, ConfirmDialog, Dialog, NameDialog } from '../components/Dialog.jsx';
import { DeleteStructureDialog } from '../components/DeleteRecord.jsx';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { formatPaise } from '../lib/money.js';
import { flatDetailsText } from '../lib/terms.js';
import { gstLabel } from '../lib/propertyConfig.js';
import { sortFloors, sortNatural } from '../lib/naturalSort.js';
import { groupsOfRooms, isWholeUnit, unitWord } from '../lib/units.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import VacatingBadge from '../components/VacatingBadge.jsx';
import { useUpcomingVacancies } from '../state/useUpcomingVacancies.js';
import UsageMeter from '../components/UsageMeter.jsx';
import RoomBusDialog from '../components/RoomBusDialog.jsx';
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

const SHARING_LABEL = { single: 'Single', double: 'Double', triple: 'Triple', four: 'Four sharing', custom: 'Custom' };
const BED_STATE_LABEL = { occupied: 'occupied', vacant: 'vacant', reserved: 'reserved' };
const BED_SHORT = { occupied: 'Taken', vacant: 'Free', reserved: 'Hold' };
// A whole unit is occupied while it has an open tenancy. The server sends occupancy_status and the tenant ({ public_id, name }).
function flatOccupancy(room) {
  if (room.occupancy_status === 'occupied') return { tone: 'occupied', text: room.tenant ? `Occupied, ${room.tenant.name}` : 'Occupied' };
  return { tone: 'vacant', text: 'Vacant' };
}

// Everything a person can do to a unit from its card: edit, hold or release beds, hide it, delete it. The server decides what is
// allowed: its reason (409) is shown as it is, and a delete that is refused for history offers "Mark inactive instead".
function useRefreshStructure(propertyId) {
  const queryClient = useQueryClient();
  return () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ['structure', propertyId] }),
    queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
    queryClient.invalidateQueries({ queryKey: ['properties'] }),
  ]);
}

function BedHoldDialog({ room, propertyId, onClose }) {
  const refresh = useRefreshStructure(propertyId);
  const desk = room.rent_basis === 'per_desk';
  const thing = desk ? 'Desk' : 'Bed';
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const beds = room.beds || [];

  async function toggle(bed) {
    setBusyId(bed.public_id);
    setError('');
    try {
      await updateBed(bed.public_id, { status: bed.status === 'reserved' ? 'vacant' : 'reserved' });
      await refresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Dialog title={`Hold or release ${desk ? 'desks' : 'beds'} in ${room.name}`} onClose={onClose}>
      <div className="stack dlg-body">
        <p className="muted" style={{ fontSize: 14 }}>A held {thing.toLowerCase()} stays free but is marked reserved. Taken and free change by themselves when a tenant moves in or out.</p>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <ul className="bedrows">
          {beds.map((bed) => (
            <li key={bed.public_id} className="bedrow">
              <span className="wrap-any">
                <strong>{thing} {bed.label}</strong>
                <span className="muted"> {bed.status === 'occupied' ? `Taken${bed.tenant ? `, ${bed.tenant.name}` : ''}` : bed.status === 'reserved' ? 'Held' : 'Free'}</span>
              </span>
              {bed.status === 'occupied' ? null : (
                <Button variant="ghost" className="small" disabled={busyId === bed.public_id} onClick={() => toggle(bed)} aria-label={`${bed.status === 'reserved' ? 'Release' : 'Hold'} ${thing.toLowerCase()} ${bed.label}`}>
                  {bed.status === 'reserved' ? 'Release' : 'Hold'}
                </Button>
              )}
            </li>
          ))}
        </ul>
        <Button block variant="ghost" onClick={onClose}>Done</Button>
      </div>
    </Dialog>
  );
}

function UnitManage({ room, propertyId, bedBased }) {
  const navigate = useNavigate();
  const refresh = useRefreshStructure(propertyId);
  const [step, setStep] = useState(null); // sheet | inactive | active | delete | beds
  const inactive = room.status === 'inactive';
  const word = unitWord(room);
  const label = `${word} ${room.name}`;
  const bedCount = (room.beds || []).length;
  const setStatus = async (status) => { await updateRoom(room.public_id, { status }); await refresh(); };

  return (
    <>
      <Button variant="ghost" className="small" aria-label={`Manage ${label}`} onClick={() => setStep('sheet')}>
        <Icon name="settings" size={18} />
        Manage
      </Button>
      {step === 'sheet' ? (
        <ActionSheet
          title={label}
          onClose={() => setStep(null)}
          actions={[
            { key: 'bus', label: 'Room Bus and door QR', icon: 'message', onClick: () => setStep('bus') },
            { key: 'edit', label: 'Edit', icon: 'edit', onClick: () => navigate(`/rooms/${room.public_id}/edit`) },
            { key: 'beds', label: bedBased ? `Hold or release ${room.rent_basis === 'per_desk' ? 'desks' : 'beds'}` : '', icon: 'bed', hidden: !bedBased || bedCount === 0, onClick: () => setStep('beds') },
            { key: 'status', label: inactive ? 'Mark active' : 'Mark inactive', icon: 'eyeOff', onClick: () => setStep(inactive ? 'active' : 'inactive') },
            { key: 'delete', label: 'Delete', icon: 'trash', danger: true, onClick: () => setStep('delete') },
          ]}
        />
      ) : null}
      {step === 'bus' ? <RoomBusDialog room={room} onClose={() => setStep(null)} /> : null}
      {step === 'beds' ? <BedHoldDialog room={room} propertyId={propertyId} onClose={() => setStep(null)} /> : null}
      {step === 'inactive' ? (
        <ConfirmDialog title={`Mark ${label} inactive?`} confirmLabel="Mark inactive" onConfirm={() => setStatus('inactive')} onCancel={() => setStep(null)}>
          <p>It is left out of the lists you assign a tenant from, and stays in your history. You can mark it active again.</p>
        </ConfirmDialog>
      ) : null}
      {step === 'active' ? (
        <ConfirmDialog title={`Mark ${label} active?`} confirmLabel="Mark active" onConfirm={() => setStatus('active')} onCancel={() => setStep(null)}>
          <p>It can take a tenant again.</p>
        </ConfirmDialog>
      ) : null}
      {step === 'delete' ? (
        <DeleteStructureDialog
          kind="room" id={room.public_id} name={label}
          title={`Delete ${label}?`}
          confirmLabel="Delete"
          plain={() => deleteRoom(room.public_id)}
          onDeleted={() => refresh()}
          onClose={() => setStep(null)}
          fallback={inactive ? null : { when: (err) => err.status === 409 && /inactive/.test(err.message), label: 'Mark inactive instead', run: () => setStatus('inactive') }}
        >
          <p>This deletes {label}{bedBased ? ` and its ${bedCount} ${bedCount === 1 ? (room.rent_basis === 'per_desk' ? 'desk' : 'bed') : (room.rent_basis === 'per_desk' ? 'desks' : 'beds')}` : ''}. This can not be undone.</p>
          <p className="muted" style={{ fontSize: 14 }}>If a tenant has ever lived here, the owner is offered to delete it with its tenancies and payments, or to mark it inactive instead.</p>
        </DeleteStructureDialog>
      ) : null}
    </>
  );
}

// A whole unit: flat, house, shop, office or cabin. One rent, no sharing type, no beds.
function UnitCard({ room, meterGroupName, propertyId }) {
  const occ = flatOccupancy(room);
  const sqft = room.rent_basis === 'per_sqft';
  const monthly = room.monthly_rent_paise != null ? room.monthly_rent_paise : room.base_rent_paise;
  const showOccupants = room.unit_category === 'flat' || room.unit_category === 'house' || room.unit_category === 'cabin';
  const { byUnit } = useUpcomingVacancies();
  const leaving = byUnit.get(room.public_id);
  return (
    <Card className={`room-card flat-card${room.status === 'inactive' ? ' is-inactive' : ''}`} as="article">
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <div className="stack" style={{ gap: 2, minWidth: 0 }}>
          <h3 className="num wrap-any" style={{ fontSize: 20 }}>{unitWord(room)} {room.name}</h3>
          <p className="muted wrap-any" style={{ fontSize: 14 }}>
            {flatDetailsText(room)}
            {meterGroupName ? `, ${meterGroupName}` : ''}
          </p>
        </div>
        <div className="stack" style={{ gap: 2, textAlign: 'right', flex: 'none' }}>
          <span className="num" style={{ fontWeight: 600, fontSize: 16 }}>{formatPaise(monthly)}</span>
          <span className="muted" style={{ fontSize: 14 }}>/ month</span>
          {sqft ? <span className="muted" style={{ fontSize: 14 }}>{formatPaise(room.base_rent_paise)} / sq ft</span> : null}
        </div>
      </div>
      <div className="flat-meta">
        <span className={`occ-chip ${occ.tone}`}>{occ.text}</span>
        <VacatingBadge vacancy={leaving} />
        {room.gst && room.gst.enabled ? <span className="occ-chip gst">GST {gstLabel(room.gst.rate_bps)}</span> : null}
        {showOccupants ? <span className="muted" style={{ fontSize: 14 }}>Up to {room.capacity} {room.capacity === 1 ? 'occupant' : 'occupants'}</span> : null}
      </div>
      <div className="unit-actions">
        {room.status === 'inactive' ? <span className="occ-chip inactive">Inactive</span> : room.occupancy_status === 'occupied' && room.tenant
          ? <Link to={`/tenants/${room.tenant.public_id}`} className="btn ghost small">Open {room.tenant.name}</Link>
          : <Link to={`/tenancies/new?room=${room.public_id}`} className="btn small">Assign tenant</Link>}
        <UnitManage room={room} propertyId={propertyId} bedBased={false} />
      </div>
    </Card>
  );
}

function AddFloorForm({ buildingId, nextSort, propertyId, onDone }) {
  const queryClient = useQueryClient();
  const [label, setLabel] = useState('');
  const [fieldError, setFieldError] = useState('');
  const mutation = useMutation({
    mutationFn: (body) => addFloor(buildingId, body),
    onSuccess: async (res) => {
      await queryClient.invalidateQueries({ queryKey: ['structure', propertyId] });
      onDone(res && res.floor ? res.floor.public_id : null);
    },
  });

  function submit(e) {
    e.preventDefault();
    if (!label.trim()) {
      setFieldError('Enter a floor name, for example Ground or 1st.');
      return;
    }
    setFieldError('');
    mutation.mutate({ label: label.trim(), sort_order: nextSort });
  }

  return (
    <Card title="Add floor">
      <form className="stack" onSubmit={submit} noValidate>
        {mutation.error ? <div className="inline-error" role="alert">{mutation.error.message}</div> : null}
        <Field label="Floor name" error={fieldError} value={label} onChange={(e) => setLabel(e.target.value)} autoComplete="off" />
        <div className="row">
          <Button type="submit" disabled={mutation.isPending}>{mutation.isPending ? 'Adding' : 'Add floor'}</Button>
          <Button variant="ghost" onClick={() => onDone(null)}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

// Bed rooms (per_bed) and desk halls (per_desk) keep the bed style card: every bed or desk has its own state.
function BedRoomCard({ room, meterGroupName, propertyId }) {
  const desk = room.rent_basis === 'per_desk';
  const thing = desk ? 'Desk' : 'Bed';
  const { byBed } = useUpcomingVacancies();
  return (
    <Card className={`room-card${room.status === 'inactive' ? ' is-inactive' : ''}`} as="article">
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <div className="stack" style={{ gap: 2, minWidth: 0 }}>
          <h3 className="num wrap-any" style={{ fontSize: 20 }}>{unitWord(room)} {room.name}</h3>
          <p className="muted wrap-any" style={{ fontSize: 14 }}>
            {desk ? `${room.capacity} ${room.capacity === 1 ? 'desk' : 'desks'}` : `${SHARING_LABEL[room.sharing_type] || room.sharing_type} sharing`}
            {meterGroupName ? `, ${meterGroupName}` : ''}
          </p>
        </div>
        <div className="stack" style={{ gap: 2, textAlign: 'right', flex: 'none' }}>
          <span className="num" style={{ fontWeight: 600, fontSize: 16 }}>{formatPaise(room.base_rent_paise)}</span>
          <span className="muted" style={{ fontSize: 14 }}>{desk ? 'per desk / month' : 'per bed / month'}</span>
        </div>
      </div>
      {(room.beds || []).some((b) => b.tenant) ? (
        <ul className="bed-tenants" aria-label="Who stays where">
          {room.beds.filter((b) => b.tenant).map((b) => <li key={b.public_id} className="wrap-any">{thing} {b.label}: {b.tenant.name}</li>)}
        </ul>
      ) : null}
      <div className="bed-list" style={{ marginTop: 12 }}>
        {(room.beds || []).length === 0 ? (
          <span className="muted" style={{ fontSize: 14 }}>{desk ? 'No desks created' : 'No beds created'}</span>
        ) : (
          room.beds.map((bed) => {
            const taken = bed.status === 'occupied' && bed.tenant;
            const leaving = byBed.get(bed.public_id);
            const label = `${thing} ${bed.label}, ${BED_STATE_LABEL[bed.status] || bed.status}${taken ? `, ${bed.tenant.name}` : ''}${leaving ? ', vacating soon' : ''}`;
            const chip = (
              <>
                <span className="bl">{thing} {bed.label}</span>
                <span className="bs">{BED_SHORT[bed.status] || bed.status}</span>
                {leaving ? <VacatingBadge vacancy={leaving} compact /> : null}
              </>
            );
            // A taken bed opens its tenant, a free or held one starts an assignment. A bed's status is never set by hand to occupied.
            return taken ? (
              <Link key={bed.public_id} to={`/tenants/${bed.tenant.public_id}`} className={`bed ${bed.status}`} aria-label={label} title={bed.tenant.name}>{chip}</Link>
            ) : (
              <Link key={bed.public_id} to={`/tenancies/new?bed=${bed.public_id}`} className={`bed ${bed.status}`} aria-label={`${label}. Assign a tenant`}>{chip}</Link>
            );
          })
        )}
      </div>
      <div className="unit-actions">
        {room.status === 'inactive' ? <span className="occ-chip inactive">Inactive</span> : null}
        <UnitManage room={room} propertyId={propertyId} bedBased />
      </div>
    </Card>
  );
}

// How a unit is drawn follows its rent basis: whole units never show sharing, per bed or bed counts.
function RoomCard({ room, meterGroupName, propertyId }) {
  if (isWholeUnit(room)) return <UnitCard room={room} meterGroupName={meterGroupName} propertyId={propertyId} />;
  return <BedRoomCard room={room} meterGroupName={meterGroupName} propertyId={propertyId} />;
}

// Rename, add and delete of floors and buildings. A floor or building with a tenant in its history can not be deleted: the server
// says so and the message is shown as it is (there is no inactive for them, their units can be marked inactive).
function FloorManage({ building, buildings, floor, propertyId, onPickBuilding, onFloorGone, onBuildingGone }) {
  const refresh = useRefreshStructure(propertyId);
  const [step, setStep] = useState(null);
  const close = () => setStep(null);
  const unitsOnFloor = floor ? (floor.rooms || []).length : 0;
  const unitsInBuilding = building ? (building.floors || []).reduce((n, f) => n + (f.rooms || []).length, 0) : 0;

  return (
    <>
      <div className="manage-row">
        <Button variant="ghost" className="small" onClick={() => setStep('sheet')}>
          <Icon name="settings" size={18} />
          Manage floors and buildings
        </Button>
      </div>
      {step === 'sheet' ? (
        <ActionSheet
          title="Floors and buildings"
          onClose={close}
          actions={[
            { key: 'rf', label: floor ? `Rename floor ${floor.label}` : '', icon: 'edit', hidden: !floor, onClick: () => setStep('renameFloor') },
            { key: 'df', label: floor ? `Delete floor ${floor.label}` : '', icon: 'trash', danger: true, hidden: !floor, onClick: () => setStep('deleteFloor') },
            { key: 'ab', label: 'Add a building', icon: 'plus', onClick: () => setStep('addBuilding') },
            { key: 'rb', label: building ? `Rename building ${building.name}` : '', icon: 'edit', hidden: !building, onClick: () => setStep('renameBuilding') },
            { key: 'db', label: building ? `Delete building ${building.name}` : '', icon: 'trash', danger: true, hidden: !building || buildings.length < 2, onClick: () => setStep('deleteBuilding') },
          ]}
        />
      ) : null}
      {step === 'renameFloor' && floor ? (
        <NameDialog title="Rename floor" label="Floor name" initial={floor.label} maxLength={50} onCancel={close} onSubmit={async (v) => { await updateFloor(floor.public_id, { label: v }); await refresh(); }} />
      ) : null}
      {step === 'addBuilding' ? (
        <NameDialog
          title="Add a building"
          label="Building name"
          confirmLabel="Add building"
          onCancel={close}
          onSubmit={async (v) => { const res = await addBuilding(propertyId, { name: v }); await refresh(); onPickBuilding(res.building.public_id); }}
        />
      ) : null}
      {step === 'renameBuilding' && building ? (
        <NameDialog title="Rename building" label="Building name" initial={building.name} onCancel={close} onSubmit={async (v) => { await updateBuilding(building.public_id, { name: v }); await refresh(); }} />
      ) : null}
      {step === 'deleteFloor' && floor ? (
        <DeleteStructureDialog kind="floor" id={floor.public_id} name={`floor ${floor.label}`} title={`Delete floor ${floor.label}?`} confirmLabel="Delete floor" onClose={close}
          plain={() => deleteFloor(floor.public_id)} onDeleted={async () => { await refresh(); onFloorGone(); }}>
          <p>This deletes the floor{unitsOnFloor > 0 ? ` and its ${unitsOnFloor} ${unitsOnFloor === 1 ? 'unit' : 'units'}` : ''}. This can not be undone.</p>
          <p className="muted" style={{ fontSize: 14 }}>If a tenant has ever lived on this floor, the owner is offered to delete it with the tenancies and payments, or you can mark its units inactive instead.</p>
        </DeleteStructureDialog>
      ) : null}
      {step === 'deleteBuilding' && building ? (
        <ConfirmDialog title={`Delete building ${building.name}?`} confirmLabel="Delete building" danger onCancel={close} onConfirm={async () => { await deleteBuilding(building.public_id); await refresh(); onBuildingGone(); }}>
          <p>This deletes the building, its {(building.floors || []).length} {(building.floors || []).length === 1 ? 'floor' : 'floors'} and its {unitsInBuilding} {unitsInBuilding === 1 ? 'unit' : 'units'}. This can not be undone.</p>
          <p className="muted" style={{ fontSize: 14 }}>A building where a tenant has ever lived can not be deleted. A property keeps at least one building.</p>
        </ConfirmDialog>
      ) : null}
    </>
  );
}

export default function Rooms() {
  const navigate = useNavigate();
  const location = useLocation();
  const { propertiesQuery, selected, propertyId, isAll, structureQuery, terms } = useSelectedProperty();
  const justCreated = Boolean(location.state && location.state.justCreated);
  // The open building and floor live in the URL (?building=&floor=), so an edit, a save or a refetch never sends the page back to the first floor.
  const [params, setParams] = useSearchParams();
  const buildingId = params.get('building');
  const floorId = params.get('floor');
  const setSel = useCallback((patch) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k); }
      return next;
    }, { replace: true });
  }, [setParams]);
    const setFloorId = (id) => setSel({ floor: id });
  const [addingFloor, setAddingFloor] = useState(false);

  const structure = structureQuery.data;
  const buildings = structure?.buildings ?? [];
  const building = buildings.find((b) => b.public_id === buildingId) || buildings[0] || null;
  const floors = useMemo(() => sortFloors(building?.floors ?? []), [building]);
  const floor = floors.find((f) => f.public_id === floorId) || floors[0] || null;

  // Only a missing or stale id (a deleted floor) falls back to the first floor, and the URL is corrected in place.
  useEffect(() => {
    if (floor && floor.public_id !== floorId) setSel({ floor: floor.public_id });
  }, [floor, floorId, setSel]);

  // Scroll position per property and floor: saved while the page scrolls, restored once the floor is on screen again.
  const scrollKey = `rooms-scroll:${propertyId}:${floor ? floor.public_id : ''}`;
  const ready = Boolean(floor);
  useLayoutEffect(() => {
    if (!ready) return undefined;
    try { const y = Number(sessionStorage.getItem(scrollKey)); if (y > 0) window.scrollTo(0, y); } catch { /* storage blocked */ }
    let t = null;
    const save = () => { clearTimeout(t); t = setTimeout(() => { try { sessionStorage.setItem(scrollKey, String(window.scrollY)); } catch { /* storage blocked */ } }, 100); };
    window.addEventListener('scroll', save, { passive: true });
    return () => { clearTimeout(t); window.removeEventListener('scroll', save); try { sessionStorage.setItem(scrollKey, String(window.scrollY)); } catch { /* storage blocked */ } };
  }, [scrollKey, ready]);

  const meterNames = useMemo(() => {
    const map = {};
    for (const g of structure?.meter_groups ?? []) map[g.public_id] = g.name;
    return map;
  }, [structure]);

  const rooms = useMemo(() => sortNatural(floor?.rooms ?? [], 'name'), [floor]);
  const groups = groupsOfRooms(rooms);
  const hasBedGroup = groups.some((g) => g.key === 'beds' || g.key === 'desks');

  const addUrl = floor ? `/rooms/add?floor=${floor.public_id}` : '/rooms/add';
  const eyebrow = selected ? `${selected.name}${building && buildings.length > 1 ? `, ${building.name}` : ''}` : undefined;
  const header = (
    <PageHeader
      eyebrow={isAll ? 'All properties' : eyebrow}
      title={terms.nav}
      actions={
        isAll ? null : (
          <>
            <Link to="/meters/scan" className="icon-btn" aria-label="Scan sub-meter" title="Scan sub-meter">
              <Icon name="camera" />
            </Link>
            <Link to="/properties/settings" className="icon-btn" aria-label="Property settings">
              <Icon name="settings" />
            </Link>
            <button type="button" className="icon-btn primary mobile-only" aria-label={terms.add} onClick={() => navigate(addUrl)}>
              <Icon name="plus" />
            </button>
          </>
        )
      }
    />
  );

  if (propertiesQuery.isPending || (propertyId && structureQuery.isPending)) {
    return (
      <AppShell>
        {header}
        <ScreenSkeleton />
      </AppShell>
    );
  }

  if (propertiesQuery.isError) {
    return (
      <AppShell>
        {header}
        <ErrorState error={propertiesQuery.error} onRetry={() => propertiesQuery.refetch()} />
      </AppShell>
    );
  }

  if (isAll) {
    return (
      <AppShell>
        {header}
        <PropertyChooser title="Pick a property" text="Units belong to one property. Pick the property whose units you want to see." />
      </AppShell>
    );
  }

  if (!selected) {
    return (
      <AppShell>
        {header}
        <EmptyState title="No property open" text="Pick a property from the switcher at the top." />
      </AppShell>
    );
  }

  if (structureQuery.isError) {
    return (
      <AppShell>
        {header}
        <ErrorState error={structureQuery.error} onRetry={() => structureQuery.refetch()} />
      </AppShell>
    );
  }

  return (
    <AppShell>
      {header}
      <div className="usage-row"><UsageMeter /></div>

      {buildings.length > 1 ? (
        <Field label="Building">
          {(p) => (
            <select
              {...p}
              className="select"
              value={building ? building.public_id : ''}
              onChange={(e) => {
                setSel({ building: e.target.value, floor: null });
              }}
            >
              {buildings.map((b) => (
                <option key={b.public_id} value={b.public_id}>{b.name}</option>
              ))}
            </select>
          )}
        </Field>
      ) : null}

      <div className="rooms-toolbar">
      <ChipRow role="tablist" aria-label="Floors">
        {floors.map((f) => (
          <button
            key={f.public_id}
            type="button"
            role="tab"
            aria-selected={floor && f.public_id === floor.public_id}
            className={`chip${floor && f.public_id === floor.public_id ? ' active' : ''}`}
            onClick={() => setFloorId(f.public_id)}
          >
            {f.label}
          </button>
        ))}
        {building ? (
          <button type="button" className="chip" onClick={() => setAddingFloor(true)}>
            + Add floor
          </button>
        ) : null}
      </ChipRow>
      <Button className="desk-only-btn" onClick={() => navigate(addUrl)}>
        <Icon name="plus" size={18} />
        {terms.add}
      </Button>
      </div>

      {building && !isAll ? (
        <FloorManage
          building={building}
          buildings={buildings}
          floor={floor}
          propertyId={propertyId}
          onPickBuilding={(id) => setSel({ building: id, floor: null })}
          onFloorGone={() => setFloorId(null)}
          onBuildingGone={() => setSel({ building: null, floor: null })}
        />
      ) : null}

      {addingFloor && building ? (
        <AddFloorForm
          buildingId={building.public_id}
          propertyId={propertyId}
          nextSort={floors.length > 0 ? Math.max(...floors.map((f) => f.sort_order)) + 1 : 0}
          onDone={(newId) => { setAddingFloor(false); if (newId) setFloorId(newId); }}
        />
      ) : null}

      {justCreated ? (
        <Card title="Property created">
          <div className="stack">
            <p className="muted">{floors.length === 0 ? 'Add a floor first, then add your first unit to it.' : 'Your property is ready.'}</p>
            {floors.length === 0 && building ? (
              <Button onClick={() => setAddingFloor(true)}>Add floor</Button>
            ) : (
              <Button onClick={() => navigate(addUrl)}>{terms.first}</Button>
            )}
          </div>
        </Card>
      ) : null}

      {floor ? (
        <>
          <div className="rooms-summary">
          <div className="rooms-groups">
            {groups.map((g) => (
              <div className="stack" style={{ gap: 8 }} key={g.key}>
                {groups.length > 1 ? <span className="group-label">{g.label}</span> : null}
                <div className={`stat-row${g.stats.reserved > 0 ? ' four' : ''}`}>
                  <div className="stat"><span className="num">{g.stats.total}</span><span className="label">{g.totalLabel}</span></div>
                  <div className="stat solid"><span className="num">{g.stats.occupied}</span><span className="label">Occupied</span></div>
                  <div className="stat outline"><span className="num">{g.stats.vacant}</span><span className="label">Vacant</span></div>
                  {g.stats.reserved > 0 ? <div className="stat"><span className="num">{g.stats.reserved}</span><span className="label">Reserved</span></div> : null}
                </div>
              </div>
            ))}
          </div>

          <div className="legend" aria-label="Legend">
            <span><span className="dot" style={{ background: 'var(--btn-bg)' }} />Occupied</span>
            <span><span className="dot" style={{ background: '#fff', border: '1px solid #6b7fa3' }} />Vacant</span>
            {hasBedGroup ? <span><span className="dot" style={{ background: 'var(--amber-100)', border: '1px solid #e8b64a' }} />Reserved</span> : null}
          </div>
          </div>

          {rooms.length === 0 ? (
            <EmptyState
              icon="rooms"
              title={terms.emptyFloorTitle}
              text={terms.emptyFloor}
              action={<Button onClick={() => navigate(addUrl)}>{terms.add}</Button>}
            />
          ) : (
            <div className="room-grid">
              {rooms.map((r) => (
                <RoomCard key={r.public_id} room={r} propertyId={propertyId} meterGroupName={r.meter_group_public_id ? meterNames[r.meter_group_public_id] : null} />
              ))}
            </div>
          )}
        </>
      ) : (
        <EmptyState
          icon="building"
          title="No floors yet"
          text={terms.afterFloor}
          action={building ? <Button onClick={() => setAddingFloor(true)}>Add floor</Button> : null}
        />
      )}
    </AppShell>
  );
}
