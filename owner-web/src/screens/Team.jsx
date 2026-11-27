import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { addStaff, listStaff, staffAuthenticator, updateStaff } from '../api/team.js';
import AuthenticatorQr from '../components/AuthenticatorQr.jsx';
import { PHONE_MESSAGE, isValidIndianMobile } from '../lib/phone.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Badge from '../components/Badge.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ConfirmDialog, Dialog } from '../components/Dialog.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const ADDED = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });

function addedOn(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : ADDED.format(d);
}

function showPhone(e164) {
  return String(e164 || '').replace(/^\+91(\d{5})(\d{5})$/, '+91 $1 $2');
}

// The words come from the server (the one list the role tests check), so this copy can not drift from the real rules.
function Abilities({ abilities }) {
  return (
    <Card title="What staff can do">
      <div className="stack">
        <ul className="ability-list" aria-label="Staff can">
          {abilities.can.map((text) => (
            <li key={text}><span className="ab-ico yes" aria-hidden="true"><Icon name="check" size={16} /></span><span>{text}</span></li>
          ))}
        </ul>
        <span className="group-label">Staff can not</span>
        <ul className="ability-list" aria-label="Staff can not">
          {abilities.cannot.map((text) => (
            <li key={text}><span className="ab-ico no" aria-hidden="true"><Icon name="x" size={16} /></span><span>{text}</span></li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

function AddStaffDialog({ onClose, onAdded }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: (body) => addStaff(body),
    onSuccess: async (res) => { await onAdded(res); },
    onError: (err) => setError(err.message),
  });

  function submit(e) {
    e.preventDefault();
    const found = {};
    if (!name.trim()) found.name = 'Enter their name.';
    if (!isValidIndianMobile(phone)) found.phone = PHONE_MESSAGE;
    setErrors(found);
    setError('');
    if (Object.keys(found).length > 0) return;
    mutation.mutate({ name: name.trim(), phone: phone.replace(/[\s()-]/g, '') });
  }

  return (
    <Dialog title="Add a staff member" onClose={onClose} busy={mutation.isPending}>
      <form className="stack dlg-body" onSubmit={submit} noValidate>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Field label="Name" error={errors.name} value={name} maxLength={100} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        <Field
          label="Mobile number"
          error={errors.phone}
          hint="They sign in with this number and a code from an authenticator app. You show them a QR code next. Nothing is texted."
          value={phone}
          inputMode="numeric"
          autoComplete="off"
          onChange={(e) => setPhone(e.target.value)}
        />
        <div className="dlg-actions">
          <Button type="submit" block disabled={mutation.isPending}>{mutation.isPending ? 'Adding' : 'Add staff member'}</Button>
          <Button block variant="ghost" disabled={mutation.isPending} onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Dialog>
  );
}

// Shown right after adding a staff member, and again from "App QR". The staff member scans it, then logs in with the app code.
function QrDialog({ name, auth, onClose }) {
  return (
    <Dialog title={`App QR for ${name}`} onClose={onClose}>
      <div className="stack dlg-body">
        <p className="muted">Ask {name} to open an authenticator app (Google Authenticator, Authy), add an account and scan this. Then they log in with their mobile number and the 6 digit code from the app. Do not send this picture in chat.</p>
        <AuthenticatorQr uri={auth.otpauth_uri} secret={auth.secret} />
        <div className="dlg-actions"><Button block onClick={onClose}>Done</Button></div>
      </div>
    </Dialog>
  );
}

export default function Team() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['staff'], queryFn: listStaff });
  const [adding, setAdding] = useState(false);
  const [target, setTarget] = useState(null); // { staff, status }
  const [qr, setQr] = useState(null); // { name, auth }
  const [redo, setRedo] = useState(null); // staff member whose QR is being remade
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['staff'] });

  const header = (
    <PageHeader
      title="Team"
      phoneSwitcher={false}
      actions={(
        <button type="button" className="icon-btn primary mobile-only" aria-label="Add staff member" onClick={() => setAdding(true)}>
          <Icon name="plus" />
        </button>
      )}
    />
  );

  if (query.isPending) return <AppShell>{header}<ScreenSkeleton /></AppShell>;
  if (query.isError) return <AppShell>{header}<ErrorState error={query.error} onRetry={() => query.refetch()} /></AppShell>;

  const { staff, abilities } = query.data;
  const off = target && target.status === 'inactive';

  return (
    <AppShell>
      {header}
      <div className="stack team-wrap">
        <Button className="desk-only-btn" onClick={() => setAdding(true)}>
          <Icon name="plus" size={18} />
          Add staff member
        </Button>
        {staff.length === 0 ? (
          <EmptyState
            icon="users"
            title="No staff yet"
            text="Add the people who help you run the place. They get their own sign in and see only what staff may see."
            action={<Button onClick={() => setAdding(true)}>Add staff member</Button>}
          />
        ) : (
          <ul className="staff-list" aria-label="Staff">
            {staff.map((s) => (
              <li key={s.public_id} className="card staff-item">
                <div className="stack" style={{ gap: 2, minWidth: 0 }}>
                  <strong className="wrap-any">{s.name}</strong>
                  <span className="muted num">{showPhone(s.phone)}</span>
                  <span className="muted" style={{ fontSize: 14 }}>Added {addedOn(s.created_at)}</span>
                </div>
                <div className="stack staff-side">
                  <Badge tone={s.status === 'active' ? 'paid' : 'pending'}>{s.status === 'active' ? 'Active' : 'Inactive'}</Badge>
                  {s.status === 'active' ? (
                    <Button variant="ghost" className="small" aria-label={`New app QR for ${s.name}`} onClick={() => setRedo(s)}>
                      {s.has_authenticator ? 'New app QR' : 'App QR'}
                    </Button>
                  ) : null}
                  <Button
                    variant={s.status === 'active' ? 'danger' : 'ghost'}
                    className="small"
                    aria-label={`${s.status === 'active' ? 'Deactivate' : 'Reactivate'} ${s.name}`}
                    onClick={() => setTarget({ staff: s, status: s.status === 'active' ? 'inactive' : 'active' })}
                  >
                    {s.status === 'active' ? 'Deactivate' : 'Reactivate'}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <Abilities abilities={abilities} />
      </div>
      {adding ? <AddStaffDialog onClose={() => setAdding(false)} onAdded={async (res) => { await refresh(); setAdding(false); if (res && res.authenticator) setQr({ name: res.staff.name, auth: res.authenticator }); }} /> : null}
      {qr ? <QrDialog name={qr.name} auth={qr.auth} onClose={() => setQr(null)} /> : null}
      {redo ? (
        <ConfirmDialog
          title={`Make a new app QR for ${redo.name}?`}
          confirmLabel="Make new QR"
          onConfirm={async () => { const res = await staffAuthenticator(redo.public_id); await refresh(); setQr({ name: redo.name, auth: res.authenticator }); setRedo(null); }}
          onCancel={() => setRedo(null)}
        >
          <p>The old app on their phone stops working at once. They scan the new QR and log in with the new code.</p>
        </ConfirmDialog>
      ) : null}
      {target ? (
        <ConfirmDialog
          title={`${off ? 'Deactivate' : 'Reactivate'} ${target.staff.name}?`}
          confirmLabel={off ? 'Deactivate' : 'Reactivate'}
          danger={off}
          onConfirm={async () => { await updateStaff(target.staff.public_id, { status: target.status }); await refresh(); }}
          onCancel={() => setTarget(null)}
        >
          <p>{off ? 'They are signed out at once and can not sign in until you reactivate them. What they recorded stays.' : 'They can sign in again with their number.'}</p>
        </ConfirmDialog>
      ) : null}
    </AppShell>
  );
}
