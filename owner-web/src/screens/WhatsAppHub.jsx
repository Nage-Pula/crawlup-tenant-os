import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createBotItem, createTemplate, deleteBotItem, deleteTemplate, getHubStatus, listBotItems, listBroadcasts, listTemplates, previewBroadcast, sendBroadcast,
  submitTemplateToMeta, syncAllTemplates, syncSystemTemplates, syncTemplate, updateBotItem, updateTemplate,
} from '../api/whatsappHub.js';
import { listTenants } from '../api/rent.js';
import { getStructure } from '../api/properties.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { formatIstDay, formatIstTime } from '../lib/datetime.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Chip from '../components/Chip.jsx';
import ChipRow from '../components/ChipRow.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Switch from '../components/Switch.jsx';
import Icon from '../components/Icon.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

// The WhatsApp hub (owner only): reusable templates, a targeted send with a live cost preview, and the host's own rows in the tenant bot menu.
const VARS = [
  { key: 'tenant_name', label: 'Tenant name' }, { key: 'room_number', label: 'Room' }, { key: 'property_name', label: 'Property' },
  { key: 'due_amount', label: 'Amount due' }, { key: 'upi_id', label: 'UPI id' },
];
const TABS = [{ key: 'templates', label: 'Templates' }, { key: 'send', label: 'Send' }, { key: 'bot', label: 'Bot menu' }];
const rupees = (paise) => `₹${(paise / 100).toFixed(2)}`;

function useDebounced(value, ms = 400) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

function VarChips({ onPick }) {
  return (
    <div className="wh-chips" role="group" aria-label="Insert a variable">
      {VARS.map((v) => <button key={v.key} type="button" className="wh-chip" onClick={() => onPick(`{{${v.key}}}`)} title={v.label}>{`{{${v.key}}}`}</button>)}
    </div>
  );
}

function insertAt(ref, text, value, setValue) {
  const el = ref.current;
  const start = el ? el.selectionStart : value.length;
  const end = el ? el.selectionEnd : value.length;
  setValue(`${value.slice(0, start)}${text}${value.slice(end)}`);
  requestAnimationFrame(() => { if (el) { el.focus(); el.setSelectionRange(start + text.length, start + text.length); } });
}

const META_BADGE = { NONE: ['Not sent to Meta', 'vacant'], PENDING: ['Pending at Meta', 'vacant'], APPROVED: ['Approved', 'occupied'], REJECTED: ['Rejected', 'vacant'] };

// ---------------------------------------------------------------- templates
function TemplateForm({ initial, status, onDone }) {
  const qc = useQueryClient();
  const ref = useRef(null);
  const [name, setName] = useState(initial ? initial.name : '');
  const [body, setBody] = useState(initial ? initial.body : '');
  const [mode, setMode] = useState(initial ? initial.mode : 'free_form');
  const [category, setCategory] = useState(initial ? initial.category : 'UTILITY');
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: () => (initial ? updateTemplate(initial.public_id, { name, body, mode, category }) : createTemplate({ name, body, mode, category })),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['wa-templates'] }); onDone(); },
    onError: (e) => setError(e.message),
  });
  return (
    <Card title={initial ? 'Edit template' : 'New template'}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); setError(''); save.mutate(); }} noValidate>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Field label="Template name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" />
        <Field label="Message" hint="Tap a variable to add it where the cursor is. Each tenant gets their own values.">
          {(p) => <textarea {...p} ref={ref} className="input" rows={5} maxLength={1024} value={body} onChange={(e) => setBody(e.target.value)} />}
        </Field>
        <VarChips onPick={(t) => insertAt(ref, t, body, setBody)} />
        <fieldset className="wh-modes">
          <legend>How it is sent</legend>
          <label className={`wh-mode${mode === 'free_form' ? ' on' : ''}`}>
            <input type="radio" name="mode" checked={mode === 'free_form'} onChange={() => setMode('free_form')} />
            <span><strong>Quick message</strong><span className="muted">Ready now. Reaches tenants who wrote to your CrawlUP number in the last 24 hours, free.</span></span>
          </label>
          <label className={`wh-mode${mode === 'meta' ? ' on' : ''}`}>
            <input type="radio" name="mode" checked={mode === 'meta'} onChange={() => setMode('meta')} />
            <span><strong>Meta template</strong><span className="muted">Also sent to Meta for approval, so it reaches tenants outside the 24 hours (small fee per message).</span></span>
          </label>
        </fieldset>
        {mode === 'meta' ? (
          <Field label="Type of message" hint="Utility is for notices about their stay. Marketing is for offers and costs more.">
            {(p) => <select {...p} className="input" value={category} onChange={(e) => setCategory(e.target.value)}><option value="UTILITY">Utility</option><option value="MARKETING">Marketing</option></select>}
          </Field>
        ) : null}
        {mode === 'meta' && status && !status.meta_ready ? <p className="inline-info" role="note">Sending to Meta needs the WhatsApp Business Account id and token to be set up on the server. You can still save it.</p> : null}
        <div className="of-actions"><Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving' : 'Save template'}</Button><Button variant="ghost" onClick={onDone}>Cancel</Button></div>
      </form>
    </Card>
  );
}

function TemplateCard({ t, status, onEdit }) {
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const done = { onSuccess: () => { setError(''); qc.invalidateQueries({ queryKey: ['wa-templates'] }); }, onError: (e) => setError(e.message) };
  const submit = useMutation({ mutationFn: () => submitTemplateToMeta(t.public_id), ...done });
  const sync = useMutation({ mutationFn: () => syncTemplate(t.public_id), ...done });
  const remove = useMutation({ mutationFn: () => deleteTemplate(t.public_id), ...done });
  const badge = t.meta ? META_BADGE[t.meta.status] : null;
  return (
    <Card title={t.name} action={badge ? <span className={`occ-chip ${badge[1]}`}>{badge[0]}</span> : <span className="occ-chip occupied">Quick message</span>}>
      <div className="stack" style={{ gap: 10 }}>
        <p className="wh-body wrap-any">{t.body}</p>
        {t.meta && t.meta.status === 'REJECTED' && t.meta.reason ? <p className="inline-error" role="alert">Meta said: {t.meta.reason}. Edit the message and send it again.</p> : null}
        {error ? <p className="inline-error" role="alert">{error}</p> : null}
        <div className="of-actions">
          <Button variant="ghost" onClick={onEdit}><Icon name="edit" size={16} />Edit</Button>
          {t.mode === 'meta' && (!t.meta || ['NONE', 'REJECTED'].includes(t.meta.status)) ? <Button disabled={submit.isPending || !(status && status.meta_ready)} onClick={() => submit.mutate()}>{submit.isPending ? 'Sending' : 'Submit to Meta'}</Button> : null}
          {t.mode === 'meta' && t.meta && ['PENDING', 'APPROVED'].includes(t.meta.status) ? <Button variant="ghost" disabled={sync.isPending} onClick={() => sync.mutate()}>{sync.isPending ? 'Checking' : 'Check status'}</Button> : null}
          <Button variant="ghost" disabled={remove.isPending} onClick={() => { if (window.confirm(`Delete the template "${t.name}"?`)) remove.mutate(); }}><Icon name="trash" size={16} />Delete</Button>
        </div>
        {t.meta && t.meta.synced_at ? <p className="muted wh-small">Checked with Meta {formatIstDay(t.meta.synced_at)} {formatIstTime(t.meta.synced_at)}</p> : null}
      </div>
    </Card>
  );
}

function TemplatesTab({ status }) {
  const qc = useQueryClient();
  const [form, setForm] = useState(null);
  const q = useQuery({ queryKey: ['wa-templates'], queryFn: listTemplates });
  const syncAll = useMutation({ mutationFn: syncAllTemplates, onSuccess: () => qc.invalidateQueries({ queryKey: ['wa-templates'] }) });
  const sys = useMutation({ mutationFn: syncSystemTemplates });
  if (q.isPending) return <ScreenSkeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const list = q.data.templates;
  const pending = list.some((t) => t.meta && t.meta.status === 'PENDING');
  return (
    <div className="stack">
      {form ? <TemplateForm key={form === 'new' ? 'new' : form.public_id} initial={form === 'new' ? null : form} status={status} onDone={() => setForm(null)} /> : (
        <div className="of-actions">
          <Button onClick={() => setForm('new')}><Icon name="plus" size={18} />New template</Button>
          {pending ? <Button variant="ghost" disabled={syncAll.isPending || !(status && status.meta_ready)} onClick={() => syncAll.mutate()}>{syncAll.isPending ? 'Checking' : 'Check pending with Meta'}</Button> : null}
        </div>
      )}
      {!form ? (
        <Card title="CrawlUP system templates">
          <div className="stack">
            <p className="muted" style={{ margin: 0 }}>The tenant invite and the rent due notice sent from the CrawlUP Tenant Services number. One press sends them to Meta for approval, or checks their status. Safe to press again.</p>
            <div className="of-actions">
              <Button variant="ghost" disabled={sys.isPending || !(status && status.meta_ready)} onClick={() => sys.mutate()}><Icon name="send" size={16} />{sys.isPending ? 'Syncing' : 'Sync Meta templates'}</Button>
            </div>
            {sys.isError ? <p className="inline-error" role="alert">{sys.error.message}</p> : null}
            {sys.data ? (
              <ul className="of-subs" role="status">
                {(sys.data.results || []).map((r) => (
                  <li key={r.name}>
                    <span className="wrap-any">{r.name}</span>
                    <span className="muted">{r.error ? r.error : r.existed ? 'Already at Meta' : 'Submitted'}</span>
                    <span className={`occ-chip ${r.status === 'APPROVED' ? 'occupied' : 'vacant'}`}>{r.error ? 'Failed' : (META_BADGE[r.status] ? META_BADGE[r.status][0] : r.status || 'Unknown')}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </Card>
      ) : null}
      {list.length === 0 && !form ? <EmptyState icon="message" title="No template yet" text="Save a message you send often, like a rent reminder or a water notice." /> : null}
      {list.map((t) => <TemplateCard key={t.public_id} t={t} status={status} onEdit={() => setForm(t)} />)}
    </div>
  );
}

// ---------------------------------------------------------------- send
const AUDIENCES = [
  { key: 'all', label: 'All active tenants' }, { key: 'property', label: 'One property' }, { key: 'floor', label: 'A floor' },
  { key: 'rooms', label: 'Specific rooms' }, { key: 'overdue', label: 'Unpaid / overdue only' }, { key: 'tenant', label: 'One tenant' }, { key: 'phones', label: 'Any phone number' },
];
const splitList = (text) => text.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);

function SendTab({ status }) {
  const qc = useQueryClient();
  const { properties } = useSelectedProperty();
  const ref = useRef(null);
  const templates = useQuery({ queryKey: ['wa-templates'], queryFn: listTemplates });
  const [source, setSource] = useState('custom');
  const [templateId, setTemplateId] = useState('');
  const [message, setMessage] = useState('');
  const [type, setType] = useState('all');
  const [propertyId, setPropertyId] = useState('');
  const [floor, setFloor] = useState('');
  const [rooms, setRooms] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [phones, setPhones] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const tenants = useQuery({ queryKey: ['wa-tenants'], queryFn: () => listTenants({ status: 'active', limit: 100 }), enabled: type === 'tenant' });
  const prop = propertyId || (properties[0] ? properties[0].public_id : '');

  const built = useMemo(() => {
    const msg = source === 'template' ? (templateId ? { template_id: templateId } : null) : (message.trim() ? { message: message.trim() } : null);
    if (!msg) return null;
    let audience = { type };
    if (type === 'property') audience = { type, property_id: prop };
    else if (type === 'floor') { if (!floor.trim()) return null; audience = { type, property_id: prop, floor_label: floor.trim() }; }
    else if (type === 'rooms') { const list = splitList(rooms); if (list.length === 0) return null; audience = { type, ...(prop ? { property_id: prop } : {}), rooms: list }; }
    else if (type === 'tenant') { if (!tenantId) return null; audience = { type, tenant_id: tenantId }; }
    else if (type === 'phones') { const list = splitList(phones); if (list.length === 0) return null; audience = { type, phones: list }; }
    return { ...msg, audience };
  }, [source, templateId, message, type, prop, floor, rooms, tenantId, phones]);
  const key = useDebounced(built ? JSON.stringify(built) : '');
  const preview = useQuery({ queryKey: ['wa-preview', key], queryFn: () => previewBroadcast(JSON.parse(key)), enabled: Boolean(key), retry: false });
  const send = useMutation({
    mutationFn: () => sendBroadcast(built),
    onSuccess: (r) => { setResult(r.broadcast); setConfirm(false); setError(''); qc.invalidateQueries({ queryKey: ['wa-broadcasts'] }); },
    onError: (e) => { setError(e.message); setConfirm(false); },
  });
  const history = useQuery({ queryKey: ['wa-broadcasts'], queryFn: listBroadcasts });
  const p = preview.data;
  return (
    <div className="stack">
      <Card title="1. What to send">
        <div className="stack">
          <ChipRow role="group" aria-label="Message source">
            <Chip active={source === 'custom'} onClick={() => setSource('custom')}>Write a message</Chip>
            <Chip active={source === 'template'} onClick={() => setSource('template')}>Use a saved template</Chip>
          </ChipRow>
          {source === 'template' ? (
            <Field label="Template">
              {(pp) => (
                <select {...pp} className="input" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                  <option value="">Choose a template</option>
                  {(templates.data ? templates.data.templates : []).map((t) => <option key={t.public_id} value={t.public_id}>{t.name}{t.meta ? ` (${META_BADGE[t.meta.status][0]})` : ''}</option>)}
                </select>
              )}
            </Field>
          ) : (
            <>
              <Field label="Message">{(pp) => <textarea {...pp} ref={ref} className="input" rows={4} maxLength={1024} value={message} onChange={(e) => setMessage(e.target.value)} />}</Field>
              <VarChips onPick={(t) => insertAt(ref, t, message, setMessage)} />
            </>
          )}
        </div>
      </Card>
      <Card title="2. Who gets it">
        <div className="stack">
          <Field label="Send to">
            {(pp) => <select {...pp} className="input" value={type} onChange={(e) => setType(e.target.value)}>{AUDIENCES.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}</select>}
          </Field>
          {['property', 'floor', 'rooms'].includes(type) && properties.length > 0 ? (
            <Field label="Property">{(pp) => <select {...pp} className="input" value={prop} onChange={(e) => setPropertyId(e.target.value)}>{properties.map((x) => <option key={x.public_id} value={x.public_id}>{x.name}</option>)}</select>}</Field>
          ) : null}
          {type === 'floor' ? <Field label="Floor name" hint="As written in Rooms, for example Ground or First" value={floor} onChange={(e) => setFloor(e.target.value)} maxLength={60} autoComplete="off" /> : null}
          {type === 'rooms' ? <Field label="Room names" hint="Separate with commas, for example 201, 301, 302" value={rooms} onChange={(e) => setRooms(e.target.value)} autoComplete="off" /> : null}
          {type === 'tenant' ? (
            <Field label="Tenant">
              {(pp) => (
                <select {...pp} className="input" value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
                  <option value="">Choose a tenant</option>
                  {(tenants.data ? tenants.data.tenants : []).map((t) => <option key={t.public_id} value={t.public_id}>{t.name}</option>)}
                </select>
              )}
            </Field>
          ) : null}
          {type === 'phones' ? <Field label="Phone numbers" hint="10 digit mobile numbers, separated by commas or spaces" value={phones} onChange={(e) => setPhones(e.target.value)} inputMode="tel" autoComplete="off" /> : null}
        </div>
      </Card>
      <Card title="3. Check and send">
        <div className="stack">
          {!built ? <p className="muted">Write a message and choose who gets it. You will see the cost here before anything is sent.</p> : preview.isFetching && !p ? <p className="muted">Counting</p> : preview.isError ? <p className="inline-error" role="alert">{preview.error.message}</p> : p ? (
            <>
              <p className="wh-summary" role="status">{p.summary}</p>
              {p.sample ? <div className="wh-sample"><span className="muted wh-small">Example for the first person</span><p className="wrap-any">{p.sample}</p></div> : null}
              {p.not_reached > 0 ? <p className="inline-info" role="note">{p.not_reached} can not be reached yet: they have not written to your number in 24 hours and this message has no approved Meta template. Use a Meta template, or ask them to say hi to your number.</p> : null}
              {p.people.length > 0 ? (
                <ul className="wh-people">
                  {p.people.map((x, i) => <li key={`${x.phone_last4}-${i}`}><span className="ellipsis">{x.name}{x.room ? ` · ${x.room}` : ''}</span><span className="muted">…{x.phone_last4}</span><span className={`occ-chip ${x.route === 'none' ? 'vacant' : 'occupied'}`}>{x.route === 'free' ? 'Free' : x.route === 'template' ? 'Template' : 'Not reached'}</span></li>)}
                </ul>
              ) : null}
            </>
          ) : null}
          {error ? <div className="inline-error" role="alert">{error}</div> : null}
          {result ? <p className="saved-note" role="status">{result.summary}. Estimated cost {rupees(result.est_cost_paise)}.</p> : null}
          {status && !status.whatsapp_configured ? <p className="inline-info" role="note">WhatsApp is not switched on for this server yet, so sending is off.</p> : null}
          {confirm ? (
            <div className="of-actions">
              <Button disabled={send.isPending} onClick={() => send.mutate()}>{send.isPending ? 'Sending' : `Yes, send to ${p ? p.recipients : ''}`}</Button>
              <Button variant="ghost" disabled={send.isPending} onClick={() => setConfirm(false)}>Cancel</Button>
            </div>
          ) : (
            <Button block disabled={!p || p.recipients === 0 || p.inside_window + p.via_template === 0 || !(status && status.whatsapp_configured)} onClick={() => { setResult(null); setConfirm(true); }}>Send on WhatsApp</Button>
          )}
        </div>
      </Card>
      <Card title="Delivery history">
        {history.isPending ? <p className="muted">Loading</p> : history.isError ? <p className="inline-error" role="alert">{history.error.message}</p> : history.data.broadcasts.length === 0 ? <p className="muted">Nothing sent yet.</p> : (
          <ul className="wh-history">
            {history.data.broadcasts.map((b) => (
              <li key={b.public_id}>
                <div className="wh-hrow"><strong className="wrap-any">{b.label}</strong><span className="muted wh-small">{formatIstDay(b.created_at)} {formatIstTime(b.created_at)}</span></div>
                <p className="muted wh-small wrap-any">{b.preview}</p>
                <p className="wh-small">{b.sent_free + b.sent_template} of {b.recipients} sent ({b.sent_free} free, {b.sent_template} template){b.not_reached ? `, ${b.not_reached} not reached` : ''} · {rupees(b.est_cost_paise)} est.</p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------- bot menu
const KINDS = [
  { key: 'wifi', label: 'WiFi password', title: 'WiFi Password' }, { key: 'food', label: 'Food / mess timings', title: 'Food timings' }, { key: 'rules', label: 'House rules', title: 'House rules' },
  { key: 'gate', label: 'Gate timings', title: 'Gate timings' }, { key: 'emergency', label: 'Emergency contacts', title: 'Emergency contacts' }, { key: 'custom', label: 'Something else', title: '' },
];

function BotForm({ initial, onDone }) {
  const qc = useQueryClient();
  const { properties } = useSelectedProperty();
  const [kind, setKind] = useState(initial ? initial.kind : 'wifi');
  const [title, setTitle] = useState(initial ? initial.title : KINDS[0].title);
  const [body, setBody] = useState(initial ? initial.body : '');
  const [placement, setPlacement] = useState(initial ? initial.placement : 'more');
  const [scope, setScope] = useState(initial ? initial.scope : 'account');
  const [propertyId, setPropertyId] = useState(initial && initial.property ? initial.property.public_id : (properties[0] ? properties[0].public_id : ''));
  const [roomId, setRoomId] = useState(initial && initial.room ? initial.room.public_id : '');
  const [error, setError] = useState('');
  const structure = useQuery({ queryKey: ['structure', propertyId], queryFn: () => getStructure(propertyId), enabled: scope === 'room' && Boolean(propertyId) });
  const roomList = structure.data ? structure.data.buildings.flatMap((b) => b.floors.flatMap((f) => f.rooms.map((r) => ({ id: r.public_id, label: `${r.name} (${f.label})` })))) : [];
  const save = useMutation({
    mutationFn: () => {
      const target = { property_id: scope === 'account' ? null : propertyId, room_id: scope === 'room' ? roomId : null };
      if (initial) return updateBotItem(initial.public_id, { kind, title, body, placement, ...target });
      return createBotItem({ kind, title, body, placement, ...(target.property_id ? { property_id: target.property_id } : {}), ...(target.room_id ? { room_id: target.room_id } : {}) });
    },
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['wa-bot-items'] }); onDone(); },
    onError: (e) => setError(e.message),
  });
  function pickKind(value) {
    setKind(value);
    const k = KINDS.find((x) => x.key === value);
    if (k && k.title && (!title || KINDS.some((x) => x.title === title))) setTitle(k.title);
  }
  return (
    <Card title={initial ? 'Edit menu item' : 'New menu item'}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); setError(''); save.mutate(); }} noValidate>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Field label="What is it about">
          {(p) => <select {...p} className="input" value={kind} onChange={(e) => pickKind(e.target.value)}>{KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</select>}
        </Field>
        <Field label="Menu name" hint="Up to 24 characters. This is what the tenant taps." value={title} onChange={(e) => setTitle(e.target.value)} maxLength={24} autoComplete="off" />
        <Field label="Answer the tenant gets">{(p) => <textarea {...p} className="input" rows={4} maxLength={1000} value={body} onChange={(e) => setBody(e.target.value)} />}</Field>
        <Field label="Where in the menu">
          {(p) => <select {...p} className="input" value={placement} onChange={(e) => setPlacement(e.target.value)}><option value="more">Under "More / House Info"</option><option value="main">Directly in the main menu (up to 4)</option></select>}
        </Field>
        <Field label="Who sees it">
          {(p) => <select {...p} className="input" value={scope} onChange={(e) => setScope(e.target.value)}><option value="account">All my tenants</option><option value="property">Tenants of one property</option><option value="room">Tenants of one room</option></select>}
        </Field>
        {scope !== 'account' ? <Field label="Property">{(p) => <select {...p} className="input" value={propertyId} onChange={(e) => { setPropertyId(e.target.value); setRoomId(''); }}>{properties.map((x) => <option key={x.public_id} value={x.public_id}>{x.name}</option>)}</select>}</Field> : null}
        {scope === 'room' ? <Field label="Room">{(p) => <select {...p} className="input" value={roomId} onChange={(e) => setRoomId(e.target.value)}><option value="">Choose a room</option>{roomList.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</select>}</Field> : null}
        <div className="of-actions"><Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving' : 'Save item'}</Button><Button variant="ghost" onClick={onDone}>Cancel</Button></div>
      </form>
    </Card>
  );
}

function BotTab() {
  const qc = useQueryClient();
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const q = useQuery({ queryKey: ['wa-bot-items'], queryFn: listBotItems });
  const refresh = { onSuccess: () => { setError(''); qc.invalidateQueries({ queryKey: ['wa-bot-items'] }); }, onError: (e) => setError(e.message) };
  const toggle = useMutation({ mutationFn: ({ id, on }) => updateBotItem(id, { is_active: on }), ...refresh });
  const remove = useMutation({ mutationFn: (id) => deleteBotItem(id), ...refresh });
  if (q.isPending) return <ScreenSkeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const SCOPE = { account: 'All tenants', property: 'One property', room: 'One room' };
  return (
    <div className="stack">
      <p className="inline-note" role="note">Add your own answers to the tenant WhatsApp bot. When a tenant sends HI, they see these under "More / House Info" (or straight in the menu), and the bot replies at once, any time of day. The bot itself is switched on in Integrations.</p>
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      {form ? <BotForm key={form === 'new' ? 'new' : form.public_id} initial={form === 'new' ? null : form} onDone={() => setForm(null)} /> : <div className="of-actions"><Button onClick={() => setForm('new')}><Icon name="plus" size={18} />Add a menu item</Button></div>}
      {q.data.items.length === 0 && !form ? <EmptyState icon="message" title="No menu items yet" text="Add the WiFi password, food timings, house rules, gate timings or emergency contacts." /> : null}
      {q.data.items.map((i) => (
        <Card key={i.public_id} title={i.title} action={<span className={`occ-chip ${i.is_active ? 'occupied' : 'vacant'}`}>{i.is_active ? 'On' : 'Off'}</span>}>
          <div className="stack" style={{ gap: 10 }}>
            <p className="wh-body wrap-any">{i.body}</p>
            <p className="muted wh-small">{SCOPE[i.scope]}{i.property ? ` · ${i.property.name}` : ''}{i.room ? ` · Room ${i.room.name}` : ''} · {i.placement === 'main' ? 'Main menu' : 'More / House Info'}</p>
            <Switch label="Show to tenants" checked={i.is_active} onChange={(on) => toggle.mutate({ id: i.public_id, on })} disabled={toggle.isPending} />
            <div className="of-actions">
              <Button variant="ghost" onClick={() => setForm(i)}><Icon name="edit" size={16} />Edit</Button>
              <Button variant="ghost" disabled={remove.isPending} onClick={() => { if (window.confirm(`Remove "${i.title}" from the bot menu?`)) remove.mutate(i.public_id); }}><Icon name="trash" size={16} />Remove</Button>
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}

export default function WhatsAppHub() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.some((t) => t.key === params.get('tab')) ? params.get('tab') : 'templates';
  const status = useQuery({ queryKey: ['wa-status'], queryFn: getHubStatus, retry: false });
  return (
    <AppShell>
      <PageHeader eyebrow="Owner only" title="WhatsApp" />
      <div className="stack integrations wh">
        <ChipRow role="tablist" aria-label="WhatsApp sections">
          {TABS.map((t) => <Chip key={t.key} active={tab === t.key} onClick={() => setParams({ tab: t.key }, { replace: true })}>{t.label}</Chip>)}
        </ChipRow>
        {tab === 'templates' ? <TemplatesTab status={status.data} /> : tab === 'send' ? <SendTab status={status.data} /> : <BotTab />}
      </div>
    </AppShell>
  );
}
