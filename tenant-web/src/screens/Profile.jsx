import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getProfile, setOwnPassword, updateProfile } from '../api/me.js';
import { useAuth } from '../state/AuthContext.jsx';
import TenantShell from '../components/TenantShell.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Icon from '../components/Icon.jsx';
import Field from '../components/Field.jsx';
import QueryView from '../components/QueryView.jsx';

// Only when the host allows it: name, email and business name. Never the phone number or the ID.
function EditDetails({ profile }) {
  const qc = useQueryClient();
  const [name, setName] = useState(profile.name || '');
  const [email, setEmail] = useState(profile.email || '');
  const [business, setBusiness] = useState(profile.business_name || '');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: () => updateProfile({ name: name.trim(), email: email.trim() || null, business_name: business.trim() || null }),
    onSuccess: (res) => { qc.setQueryData(['profile'], (old) => ({ ...old, profile: res.profile })); setError(''); setMsg('Saved. Your host can see the change.'); },
    onError: (err) => { setMsg(''); setError(err.message); },
  });
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); setMsg(''); save.mutate(); }} noValidate>
      <Field label="Name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      <Field label="Email" type="email" value={email} maxLength={254} autoComplete="email" onChange={(e) => setEmail(e.target.value)} />
      <Field label="Business name (optional)" value={business} maxLength={150} onChange={(e) => setBusiness(e.target.value)} />
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      {msg ? <p className="inline-note" role="status">{msg}</p> : null}
      <Button type="submit" disabled={save.isPending || !name.trim()}>{save.isPending ? 'Saving' : 'Save changes'}</Button>
    </form>
  );
}

// Optional: swap the password your host gave you for your own.
function OwnPassword({ shared }) {
  const { signIn, user } = useAuth();
  const qc = useQueryClient();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: () => {
      if (next.length < 8) throw { message: 'Use at least 8 characters.' };
      if (next !== again) throw { message: 'The two entries differ.' };
      return setOwnPassword({ currentPassword: current, password: next });
    },
    onSuccess: (res) => { signIn({ token: res.token, user }); setCurrent(''); setNext(''); setAgain(''); setError(''); setMsg('Your password is saved. Use it next time you sign in.'); qc.invalidateQueries({ queryKey: ['profile'] }); try { sessionStorage.removeItem('crawlup_pw_nudge'); } catch { /* ignore */ } },
    onError: (err) => { setMsg(''); setError(err.status === 403 ? 'The current password is not right.' : err.message); },
  });
  return (
    <div id="password"><Card title={shared ? 'Set your own password' : 'Change your password'}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); setMsg(''); setError(''); save.mutate(); }} noValidate>
        <p className="muted" style={{ fontSize: 14 }}>{shared ? 'You are using the password your host gave you. You may keep it, or choose your own now. This is optional.' : 'Choose a new password for signing in with your mobile number.'}</p>
        <Field label={shared ? 'Password your host gave you' : 'Current password'} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        <Field label="New password" type="password" autoComplete="new-password" hint="At least 8 characters." value={next} onChange={(e) => setNext(e.target.value)} />
        <Field label="Repeat the new password" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {msg ? <p className="inline-note" role="status">{msg}</p> : null}
        <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving' : 'Save password'}</Button>
      </form>
    </Card></div>
  );
}

export default function Profile() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['profile'], queryFn: getProfile });
  return (
    <TenantShell title="Profile" eyebrow="You">
      <QueryView query={q}>
        {({ profile, owner }) => (
          <div className="stack">
            <Card title="Your details">
              <div className="stack" style={{ gap: 0 }}>
                <div className="list-row"><span className="k">Name</span><span className="v wrap-any">{profile.name}</span></div>
                {profile.email ? <div className="list-row"><span className="k">Email</span><span className="v wrap-any">{profile.email}</span></div> : null}
                <div className="list-row"><span className="k">Mobile</span><span className="v wrap-any">{profile.phone}</span></div>
                {profile.details ? [['Gender', profile.details.gender], ['Date of birth', profile.details.date_of_birth], ['Emergency contact', [profile.details.emergency_contact_name, profile.details.emergency_contact_phone].filter(Boolean).join(', ')], ['Occupation', profile.details.occupation], ['Company or college', profile.details.company_or_college], ['Work shift', profile.details.work_shift], ['Vehicle', profile.details.vehicle_number], ['Home address', profile.details.home_address]]
                  .filter(([, v]) => v).map(([k, v]) => <div className="list-row" key={k}><span className="k">{k}</span><span className="v wrap-any">{v}</span></div>) : null}
                <div className="list-row"><span className="k">ID on file</span><span className="v wrap-any">{profile.id_on_file ? `${profile.id_on_file.type}, ${profile.id_on_file.masked}` : 'None'}</span></div>
              </div>
              {profile.can_edit ? null : <p className="muted" style={{ fontSize: 14, marginTop: 8 }}>To change these, ask your host.</p>}
            </Card>
            {profile.can_edit ? (
              <Card title="Edit your details">
                <EditDetails profile={profile} />
                <p className="muted" style={{ fontSize: 14, marginTop: 8 }}>Your mobile number and ID can only be changed by your host.</p>
              </Card>
            ) : null}
            <OwnPassword shared={profile.password_is_shared} />
            {owner ? (
              <Card title="Your host">
                <div className="stack" style={{ gap: 10 }}>
                  <span className="wrap-any"><strong>{owner.business_name}</strong>{owner.name ? `, ${owner.name}` : ''}</span>
                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    {owner.phone ? <a className="btn ghost" href={`tel:${owner.phone}`}><Icon name="phone" size={18} />Call</a> : null}
                    {owner.whatsapp_url ? <a className="btn ghost" href={owner.whatsapp_url} target="_blank" rel="noopener noreferrer"><Icon name="message" size={18} />WhatsApp</a> : null}
                  </div>
                </div>
              </Card>
            ) : null}
            <Card title="This device">
              <div className="stack">
                <p className="muted" style={{ fontSize: 14 }}>You sign in with your mobile number and password. Forgot it? Use Forgot password on the sign in page.</p>
                <Button variant="danger" onClick={() => { logout(); navigate('/', { replace: true }); }}>Sign out</Button>
              </div>
            </Card>
          </div>
        )}
      </QueryView>
    </TenantShell>
  );
}
