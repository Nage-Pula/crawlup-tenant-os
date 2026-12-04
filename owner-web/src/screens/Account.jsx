import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchMe, fetchSecurity, regenerateBackupCodes, revokeTrustedDevices, setPassword } from '../api/auth.js';
import BackupCodesModal from '../components/BackupCodesModal.jsx';
import SecurityIntegrations from '../components/SecurityIntegrations.jsx';
import { getAccount, updateAccount } from '../api/account.js';
import { useAuth } from '../state/AuthContext.jsx';
import { useInstall } from '../lib/install.js';
import { isIos, isStandalone } from '../lib/pwa.js';
import { APP_VERSION, SUPPORT_EMAIL } from '../lib/appInfo.js';
import { VPA_MAX, VPA_PATTERN } from '../lib/propertyConfig.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import Switch from '../components/Switch.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const ROLE_LABEL = { owner: 'Owner', staff: 'Staff' };

function Profile({ me, accountName }) {
  return (
    <Card title="Your profile">
      <dl className="kv">
        <div><dt>Name</dt><dd className="wrap-any">{me.name}</dd></div>
        <div><dt>Mobile number</dt><dd className="num">{me.phone}</dd></div>
        <div><dt>Role</dt><dd>{ROLE_LABEL[me.role] || me.role}</dd></div>
        <div><dt>Account</dt><dd className="wrap-any">{accountName}</dd></div>
      </dl>
      <p className="muted" style={{ fontSize: 14, marginTop: 8 }}>To change your name or number, write to support.</p>
    </Card>
  );
}

// Owner only. Properties may use their own UPI id (Property settings): this one is for every property that has none.
function UpiCard() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['account'], queryFn: getAccount });
  const [vpa, setVpa] = useState(null);
  const [payee, setPayee] = useState(null);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [saved, setSaved] = useState(false);
  const mutation = useMutation({
    mutationFn: (body) => updateAccount(body),
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: ['account'] }); setSaved(true); },
    onError: (err) => setFormError(err.message),
  });

  if (query.isPending) return <Card title="Where rent is paid"><p className="muted">Loading.</p></Card>;
  if (query.isError) return <Card title="Where rent is paid"><p className="muted">Could not load your UPI details. Reload the page to try again.</p></Card>;

  const account = query.data.account;
  const vpaValue = vpa === null ? account.default_upi_vpa || '' : vpa;
  const payeeValue = payee === null ? account.payee_name || '' : payee;

  function submit(e) {
    e.preventDefault();
    const found = {};
    const v = vpaValue.trim();
    if (v && (v.length > VPA_MAX || !VPA_PATTERN.test(v))) found.vpa = 'Use the form name@bank, up to 100 characters.';
    if (payeeValue.trim().length > 100) found.payee = 'Use at most 100 characters.';
    setErrors(found);
    setFormError('');
    setSaved(false);
    if (Object.keys(found).length > 0) return;
    mutation.mutate({ default_upi_vpa: v || null, payee_name: payeeValue.trim() || null });
  }

  return (
    <Card title="Where rent is paid">
      <form className="stack" onSubmit={submit} noValidate>
        <p className="muted">Tenants pay this UPI id unless a property has its own (set in Property settings).</p>
        {formError ? <div className="inline-error" role="alert">{formError}</div> : null}
        <Field label="Default UPI id" error={errors.vpa} value={vpaValue} autoComplete="off" placeholder="name@bank" onChange={(e) => { setSaved(false); setVpa(e.target.value); }} />
        <Field label="Name shown to the tenant" error={errors.payee} hint="The name on the UPI id, so the tenant can check it before paying." value={payeeValue} maxLength={100} autoComplete="off" onChange={(e) => { setSaved(false); setPayee(e.target.value); }} />
        <Button type="submit" disabled={mutation.isPending}>{mutation.isPending ? 'Saving' : 'Save UPI details'}</Button>
        {saved ? <p className="saved-note" role="status">Saved. New pay links and reminders use this.</p> : null}
      </form>
    </Card>
  );
}

// Owner only. The account level switch for "tenant may edit their own details". Off by default. When on, switching a tenant's app on asks per tenant.
function TenantEditCard() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['account'], queryFn: getAccount });
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: (v) => updateAccount({ allow_tenant_edit: v }),
    onSuccess: async () => { setError(''); await queryClient.invalidateQueries({ queryKey: ['account'] }); },
    onError: (err) => setError(err.message),
  });
  if (!query.data) return null;
  return (
    <Card title="Tenant details">
      <div className="stack">
        <Switch
          label="Allow tenant to edit their details"
          hint="Off by default. When on, you are asked for each tenant when you give them the renter app. Tenants can change their name, email and business name, never the phone number or ID, and every change appears in your Activity."
          checked={Boolean(query.data.account.allow_tenant_edit)}
          disabled={mutation.isPending}
          onChange={(v) => mutation.mutate(v)}
        />
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
      </div>
    </Card>
  );
}

// Owner only. The automatic rent reminders: which days before the due date, how many messages in the 72 hours that start on the due date, and an optional
// daily nudge after that. Each goes from the CrawlUP Tenant Services number with a Please Pay button; if the tenant writes back, you are told here (the bell)
// and on WhatsApp, and the automatic reminders pause for a day.
const PRE_CHOICES = [1, 2, 3, 4, 5, 7, 10, 15];
const DUE_TIMES = { 1: ['Due date 9:00 am'], 2: ['Due date 9:00 am', 'Next day 9:00 am'], 3: ['Due date 9:00 am', 'Next day 9:00 am', 'Day after 9:00 am'],
  4: ['Due date 9:00 am', 'Due date 6:00 pm', 'Next day 12:00 noon', 'Day after 12:00 noon'],
  5: ['Due date 9:00 am', 'Due date 6:00 pm', 'Next day 9:00 am', 'Next day 6:00 pm', 'Day after 12:00 noon'],
  6: ['Due date 9:00 am', 'Due date 6:00 pm', 'Next day 9:00 am', 'Next day 6:00 pm', 'Day after 9:00 am', 'Day after 6:00 pm'] };

function RemindersCard() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['account'], queryFn: getAccount });
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const mutation = useMutation({
    mutationFn: (r) => updateAccount({ reminder_enabled: r.enabled, reminder_pre_days: r.pre_days, reminder_due_count: r.due_count, reminder_after_daily: r.after_daily }),
    onSuccess: async () => { setError(''); setSaved(true); setDraft(null); await queryClient.invalidateQueries({ queryKey: ['account'] }); },
    onError: (err) => { setSaved(false); setError(err.message); },
  });
  if (!query.data || !query.data.account.reminders) return null;
  const r = draft || query.data.account.reminders;
  const change = (patch) => { setSaved(false); setDraft({ ...r, ...patch }); };
  // Three slots, each "days before" or none. Kept as a list that always goes from most days to fewest.
  const slot = (i) => (r.pre_days[i] === undefined ? '' : String(r.pre_days[i]));
  function setSlot(i, value) {
    const next = [0, 1, 2].map((k) => (k === i ? (value === '' ? null : Number(value)) : (r.pre_days[k] === undefined ? null : r.pre_days[k]))).filter((x) => x !== null);
    change({ pre_days: [...new Set(next)].sort((a, b) => b - a) });
  }
  const lines = [...r.pre_days.map((d) => `${d} ${d === 1 ? 'day' : 'days'} before the due date, 9:00 am`), ...(DUE_TIMES[r.due_count] || [])];
  return (
    <Card title="Rent reminders">
      <div className="stack">
        <Switch label="Send rent reminders automatically" hint="From the CrawlUP Tenant Services number, with a Please Pay button. Your UPI id is shared only when the tenant taps it." checked={r.enabled} disabled={mutation.isPending} onChange={(v) => change({ enabled: v })} />
        {r.enabled ? (
          <>
            {[0, 1, 2].map((i) => (
              <div key={i} className="field">
                <label className="group-label" htmlFor={`rem-pre-${i}`}>{['1st', '2nd', '3rd'][i]} reminder, before the due date</label>
                <select id={`rem-pre-${i}`} className="select" value={slot(i)} onChange={(e) => setSlot(i, e.target.value)}>
                  <option value="">{i === 0 ? 'No reminder before the due date' : 'None'}</option>
                  {PRE_CHOICES.map((d) => <option key={d} value={d}>{d} {d === 1 ? 'day' : 'days'} before</option>)}
                </select>
              </div>
            ))}
            <div className="field">
              <label className="group-label" htmlFor="rem-due">Messages in the 72 hours from the due date</label>
              <select id="rem-due" className="select" value={r.due_count} onChange={(e) => change({ due_count: Number(e.target.value) })}>
                {[0, 1, 2, 3, 4, 5, 6].map((c) => <option key={c} value={c}>{c === 0 ? 'None' : `${c} ${c === 1 ? 'message' : 'messages'}`}</option>)}
              </select>
              <span className="muted" style={{ fontSize: 14 }}>They are spread over the three days at daytime hours only, never at night.</span>
            </div>
            <Switch label="Keep reminding once a day after that" hint="One message a day at 9:00 am until the rent is paid." checked={r.after_daily} disabled={mutation.isPending} onChange={(v) => change({ after_daily: v })} />
            <div>
              <span className="group-label">Your schedule for each due date</span>
              {lines.length === 0 ? <p className="muted">No reminders are scheduled.</p> : <ol style={{ margin: '6px 0 0', paddingLeft: 20 }}>{lines.map((l, i) => <li key={i}>{l}</li>)}</ol>}
            </div>
            <p className="muted" style={{ fontSize: 14 }}>If a tenant writes back, you see it in the bell and on WhatsApp, and their reminders pause for a day so you can talk to them.</p>
          </>
        ) : <p className="muted">Reminders are off. Tenants are only reminded when you press Remind or Send on WhatsApp.</p>}
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {saved ? <p className="saved-note" role="status">Saved. The reminder job uses this from its next run.</p> : null}
        <Button onClick={() => mutation.mutate(r)} disabled={mutation.isPending || !draft}>{mutation.isPending ? 'Saving' : 'Save reminders'}</Button>
      </div>
    </Card>
  );
}

function PasswordCard({ hasPassword, done, setDone }) {
  const queryClient = useQueryClient();
  const { replaceToken } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [show, setShow] = useState(false);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const mutation = useMutation({
    mutationFn: () => setPassword({ password: next, currentPassword: hasPassword ? current : undefined }),
    onSuccess: async (res) => {
      replaceToken(res.token);
      setCurrent(''); setNext(''); setRepeat('');
      setDone(hasPassword ? 'Password changed. You were signed out of your other devices.' : 'Password saved. You can now sign in with your number and this password.');
      await queryClient.invalidateQueries({ queryKey: ['me'] });
    },
    onError: (err) => setFormError(err.message),
  });

  function submit(e) {
    e.preventDefault();
    const found = {};
    if (hasPassword && !current) found.current = 'Enter your current password.';
    if (next.length < 8) found.next = 'Use at least 8 characters.';
    else if (new TextEncoder().encode(next).length > 72) found.next = 'That is too long. Use 72 bytes or fewer.';
    if (repeat !== next) found.repeat = 'The two entries differ.';
    setErrors(found);
    setFormError('');
    setDone('');
    if (Object.keys(found).length > 0) return;
    mutation.mutate();
  }

  const type = show ? 'text' : 'password';
  return (
    <Card title={hasPassword ? 'Change password' : 'Set a password'}>
      <form className="stack" onSubmit={submit} noValidate>
        {hasPassword ? null : <p className="muted">With a password you can sign in with your number and password, without waiting for a code.</p>}
        {formError ? <div className="inline-error" role="alert">{formError}</div> : null}
        {hasPassword ? <Field label="Current password" type={type} error={errors.current} value={current} autoComplete="current-password" onChange={(e) => setCurrent(e.target.value)} /> : null}
        <Field label="New password" type={type} error={errors.next} hint="At least 8 characters." value={next} autoComplete="new-password" onChange={(e) => setNext(e.target.value)} />
        <Field label="Repeat the new password" type={type} error={errors.repeat} value={repeat} autoComplete="new-password" onChange={(e) => setRepeat(e.target.value)} />
        <Switch label="Show passwords" checked={show} onChange={setShow} />
        <Button type="submit" disabled={mutation.isPending}>{mutation.isPending ? 'Saving' : hasPassword ? 'Change password' : 'Save password'}</Button>
        {done ? <p className="saved-note" role="status">{done}</p> : null}
      </form>
    </Card>
  );
}

// Recovery codes and trusted browsers. Codes are shown once, when they are made.
function SecurityCard() {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['security'], queryFn: fetchSecurity });
  const [codes, setCodes] = useState(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const regen = useMutation({
    mutationFn: regenerateBackupCodes,
    onSuccess: async (res) => { setConfirming(false); setCodes(res.backup_codes); setError(''); await queryClient.invalidateQueries({ queryKey: ['security'] }); },
    onError: (err) => { setConfirming(false); setError(err.message); },
  });
  const revoke = useMutation({
    mutationFn: revokeTrustedDevices,
    onSuccess: async () => { setNote('Done. Every trusted device must use the app code next time.'); setError(''); await queryClient.invalidateQueries({ queryKey: ['security'] }); },
    onError: (err) => setError(err.message),
  });

  if (!q.data || !q.data.has_authenticator) return null;
  const left = q.data.backup_codes_remaining;
  const devices = q.data.trusted_devices;
  return (
    <Card title="Recovery codes and trusted devices">
      {codes ? <BackupCodesModal codes={codes} onDone={() => setCodes(null)} /> : null}
      <div className="stack">
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {note ? <p className="saved-note" role="status">{note}</p> : null}
        <p>{left === 0 ? 'You have no recovery codes left.' : `${left} of 8 recovery codes left.`}{left <= 2 ? ' Make new ones soon.' : ''}</p>
        {confirming ? (
          <div className="stack">
            <p className="muted">This ends all your old codes. Make 8 new ones?</p>
            <div className="row" style={{ gap: 8 }}>
              <Button disabled={regen.isPending} onClick={() => regen.mutate()}>{regen.isPending ? 'Please wait' : 'Make new codes'}</Button>
              <Button variant="ghost" disabled={regen.isPending} onClick={() => setConfirming(false)}>Cancel</Button>
            </div>
          </div>
        ) : (
          <Button variant="ghost" onClick={() => { setNote(''); setConfirming(true); }}>Make 8 new recovery codes</Button>
        )}
        <p className="muted">{devices === 0 ? 'No device is trusted for 30 days.' : `${devices} trusted ${devices === 1 ? 'device skips' : 'devices skip'} the app code for up to 30 days.`}</p>
        <Button variant="ghost" disabled={revoke.isPending || devices === 0} onClick={() => { setNote(''); revoke.mutate(); }}>{revoke.isPending ? 'Please wait' : 'Log out of all trusted devices'}</Button>
      </div>
    </Card>
  );
}

function InstallCard() {
  const { canInstall, promptInstall } = useInstall();
  const installed = isStandalone();
  return (
    <Card title="Install the app">
      <div className="stack">
        {installed ? <p>The app is installed on this device.</p> : canInstall ? (
          <>
            <p className="muted">Put CrawlUP on your home screen so it opens like an app.</p>
            <Button onClick={promptInstall}><Icon name="download" size={18} />Install app</Button>
          </>
        ) : (
          <p className="muted">{isIos() ? 'On iPhone: tap the Share button in Safari, then Add to Home Screen.' : 'In your browser menu choose Install app or Add to Home screen. If you do not see it, this browser may not offer it.'}</p>
        )}
      </div>
    </Card>
  );
}

export default function Account() {
  const navigate = useNavigate();
  const { user, account, logout } = useAuth();
  const meQuery = useQuery({ queryKey: ['me'], queryFn: fetchMe });
  // Kept here, not in the password card: the card is rebuilt when a first password makes it a Change password card.
  const [notice, setNotice] = useState('');
  const header = <PageHeader title="Account" phoneSwitcher={false} />;

  if (meQuery.isPending) return <AppShell>{header}<ScreenSkeleton /></AppShell>;
  if (meQuery.isError) return <AppShell>{header}<ErrorState error={meQuery.error} onRetry={() => meQuery.refetch()} /></AppShell>;

  const me = meQuery.data.user;
  const accountName = (meQuery.data.account && meQuery.data.account.name) || (account && account.name) || '';
  const owner = Boolean(user && user.role === 'owner');

  return (
    <AppShell>
      {header}
      <div className="stack account-wrap">
        <Profile me={me} accountName={accountName} />
        {owner ? <UpiCard /> : null}
        {owner ? <RemindersCard /> : null}
        {owner ? <TenantEditCard /> : null}
        <PasswordCard key={me.has_password ? 'change' : 'set'} hasPassword={Boolean(me.has_password)} done={notice} setDone={setNotice} />
        {owner ? (
          <Card title="Sign in and security">
            <p className="muted">Google Authenticator, a second step at log in, and your Google account are under <Link className="tap-link link-pad" to="/integrations">Integrations</Link>.</p>
          </Card>
        ) : <SecurityIntegrations />}
        {me.has_authenticator ? <SecurityCard /> : null}
        <InstallCard />
        <Card title="Help and about">
          <div className="stack">
            <p>Write to <a className="tap-link link-pad" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> if something is wrong.</p>
            <p className="muted">CrawlUP, version {APP_VERSION}</p>
            <Button
              variant="ghost"
              block
              onClick={() => {
                logout();
                navigate('/login', { replace: true });
              }}
            >
              <Icon name="logout" size={18} />
              Log out
            </Button>
          </div>
        </Card>
      </div>
    </AppShell>
  );
}
