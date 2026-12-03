import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { disableAppAccess, enableAppAccess, getAppAccess, inviteAppAccess, regenerateAppPassword, setSelfEdit } from '../api/requests.js';
import { getAccount } from '../api/account.js';
import Card from './Card.jsx';
import Badge from './Badge.jsx';
import Button from './Button.jsx';
import Switch from './Switch.jsx';
import SharedPassword from './SharedPassword.jsx';
import { Dialog } from './Dialog.jsx';

const STATE = {
  not_enabled: ['Not enabled', 'The tenant cannot sign in to the renter app yet.'],
  invited: ['Invited', 'Switched on. The tenant has not signed in yet.'],
  active: ['Active', 'The tenant has signed in to the renter app.'],
  disabled: ['Disabled', 'Switched off. The tenant can no longer sign in.'],
};

// "May this tenant edit their own details?" Asked when the owner switches the app on or shares the access, only while the account switch is on.
function EditChoiceDialog({ name, initial, busy, onChoose, onClose }) {
  return (
    <Dialog title="Let this tenant edit their details?" onClose={onClose} busy={busy}>
      <div className="stack dlg-body">
        <p className="wrap-any">May {name || 'this tenant'} change their own name, email and business name in the renter app? The phone number and ID can never be changed there. Every change is added to your Activity.</p>
        <div className="dlg-actions">
          <Button block disabled={busy} variant={initial ? '' : 'ghost'} onClick={() => onChoose(true)}>Yes, allow editing</Button>
          <Button block disabled={busy} variant={initial ? 'ghost' : ''} onClick={() => onChoose(false)}>No, view only</Button>
        </div>
      </div>
    </Dialog>
  );
}

// Owner only: lets this tenant sign in to the renter app (phone and a shared password now, a WhatsApp code when it is live), shows the state,
// the one time password, and the "may edit their details" choice.
export default function TenantAppAccess({ tenant }) {
  const qc = useQueryClient();
  const key = ['tenant-app', tenant.public_id];
  const query = useQuery({ queryKey: key, queryFn: () => getAppAccess(tenant.public_id) });
  const account = useQuery({ queryKey: ['account'], queryFn: getAccount });
  const [error, setError] = useState('');
  const [invite, setInvite] = useState(null);
  const [password, setPassword] = useState('');
  const [ask, setAsk] = useState(null); // 'enable' | 'invite' while the edit choice dialog is open
  const accountEdit = Boolean(account.data && account.data.account && account.data.account.allow_tenant_edit);

  const done = (res) => {
    setError('');
    if (res.invite) setInvite(res.invite);
    setPassword(res.credentials ? res.credentials.password : '');
    qc.setQueryData(key, { tenant_app: res.tenant_app });
  };
  const fail = (err) => setError(err.message);
  const enable = useMutation({ mutationFn: (allow) => enableAppAccess(tenant.public_id, allow === undefined ? {} : { allow_self_edit: allow }), onSuccess: (r) => { setAsk(null); done(r); }, onError: (e) => { setAsk(null); fail(e); } });
  const disable = useMutation({ mutationFn: () => disableAppAccess(tenant.public_id), onSuccess: (r) => { done(r); setInvite(null); setPassword(''); }, onError: fail });
  const again = useMutation({ mutationFn: (allow) => inviteAppAccess(tenant.public_id, allow === undefined ? {} : { allow_self_edit: allow }), onSuccess: (r) => { setAsk(null); done(r); }, onError: (e) => { setAsk(null); fail(e); } });
  const regen = useMutation({ mutationFn: () => regenerateAppPassword(tenant.public_id), onSuccess: done, onError: fail });
  const edit = useMutation({ mutationFn: (v) => setSelfEdit(tenant.public_id, v), onSuccess: (r) => { setError(''); qc.setQueryData(key, { tenant_app: r.tenant_app }); }, onError: fail });

  const access = query.data ? query.data.tenant_app : null;
  const state = access ? access.app_access : 'not_enabled';
  const on = state === 'invited' || state === 'active';
  const [label, hint] = STATE[state];
  const choice = access ? access.self_edit.choice : false;
  const busy = enable.isPending || disable.isPending || again.isPending || regen.isPending;

  function toggle(v) {
    setError('');
    if (!v) { disable.mutate(); return; }
    if (accountEdit) setAsk('enable'); else enable.mutate(undefined);
  }
  function choose(allow) { if (ask === 'enable') enable.mutate(allow); else again.mutate(allow); }

  return (
    <Card title="Renter app">
      <div className="stack" style={{ gap: 12 }}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Badge>{label}</Badge>
          <span className="muted wrap-any" style={{ fontSize: 14 }}>{hint}</span>
        </div>
        <Switch
          label="Let this tenant use the renter app"
          hint="Rent, payments, bills and requests. They sign in with their phone number and a password you share."
          checked={on}
          disabled={query.isPending || busy || tenant.status !== 'active'}
          onChange={toggle}
        />
        {on && accountEdit ? (
          <Switch
            label="Tenant may edit their own details"
            hint="Name, email and business name only. Not the phone number or ID."
            checked={choice}
            disabled={edit.isPending}
            onChange={(v) => { setError(''); edit.mutate(v); }}
          />
        ) : null}
        {password ? <SharedPassword phone={tenant.phone} password={password} text={invite ? invite.text : ''} onRegenerate={() => regen.mutate()} busy={busy} /> : null}
        {on ? (
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <Button variant="ghost" disabled={busy} onClick={() => (accountEdit ? setAsk('invite') : again.mutate(undefined))}>Prepare invite</Button>
            {!password ? <Button variant="ghost" disabled={busy} onClick={() => regen.mutate()}>New password</Button> : null}
          </div>
        ) : null}
        {on && !password && invite ? (
          <div className="stack">
            <p className="muted wrap-any" style={{ fontSize: 14 }}>{invite.text}</p>
            <p className="muted" style={{ fontSize: 14 }}>This message has no password. Use New password to make one you can share.</p>
          </div>
        ) : null}
        {error ? <span className="field-error" role="alert">{error}</span> : null}
      </div>
      {ask ? <EditChoiceDialog name={tenant.name} initial={choice} busy={enable.isPending || again.isPending} onChoose={choose} onClose={() => setAsk(null)} /> : null}
    </Card>
  );
}
