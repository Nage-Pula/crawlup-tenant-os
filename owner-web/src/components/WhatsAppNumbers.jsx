import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { connectEmbedded, connectNumber, disconnectConnection, getSignupConfig, listConnections, makeDefaultConnection, refreshConnection, registerConnection } from '../api/whatsappBsp.js';
import Card from './Card.jsx';
import Button from './Button.jsx';
import Field from './Field.jsx';
import EmptyState from './EmptyState.jsx';
import ErrorState from './ErrorState.jsx';
import { ScreenSkeleton } from './Spinner.jsx';

const SDK = 'https://connect.facebook.net/en_US/sdk.js';
const STATE = { connected: ['Connected', 'occupied'], pending: ['Waiting for registration', 'vacant'], disconnected: ['Disconnected', 'vacant'] };

function loadSdk(appId, version) {
  return new Promise((resolve, reject) => {
    const init = () => { window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version }); resolve(window.FB); };
    if (window.FB) { init(); return; }
    const s = document.createElement('script');
    s.src = SDK; s.async = true; s.crossOrigin = 'anonymous';
    s.onload = init;
    s.onerror = () => { s.remove(); reject(new Error('blocked')); };
    document.body.appendChild(s);
  });
}

// Meta's Embedded Signup popup answers twice: a code (FB.login callback) and the ids of the account and number (a window message).
function EmbeddedSignup({ config, onDone, onError }) {
  const [busy, setBusy] = useState(false);
  const got = useRef({ code: null, ids: null });
  const finish = async () => {
    const { code, ids } = got.current;
    if (!code || !ids) return;
    got.current = { code: null, ids: null };
    try { await connectEmbedded({ code, waba_id: ids.waba_id, phone_number_id: ids.phone_number_id }); onDone(); } catch (e) { onError(e.message); }
    setBusy(false);
  };
  useEffect(() => {
    const onMessage = (event) => {
      let host = '';
      try { host = new URL(event.origin).hostname; } catch { return; }
      if (host !== 'facebook.com' && !host.endsWith('.facebook.com')) return;
      let msg;
      try { msg = typeof event.data === 'string' ? JSON.parse(event.data) : event.data; } catch { return; }
      if (!msg || msg.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (msg.data && msg.data.phone_number_id && msg.data.waba_id) { got.current.ids = msg.data; finish(); } else if (msg.event === 'CANCEL' || msg.event === 'ERROR') setBusy(false);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  });
  async function start() {
    onError(''); setBusy(true); got.current = { code: null, ids: null };
    let FB;
    try { FB = await loadSdk(config.app_id, config.api_version); } catch { setBusy(false); onError('Meta’s signup script was blocked. Allow connect.facebook.net or connect by hand.'); return; }
    FB.login((response) => {
      const code = response && response.authResponse && response.authResponse.code;
      if (!code) { setBusy(false); return; }
      got.current.code = code;
      finish();
    }, { config_id: config.config_id, response_type: 'code', override_default_response_type: true, extras: { setup: {}, sessionInfoVersion: '3' } });
  }
  return <div className="of-actions"><Button onClick={start} disabled={busy}>{busy ? 'Waiting for Meta' : 'Connect with Meta (Embedded Signup)'}</Button></div>;
}

function ManualForm({ onDone }) {
  const [f, setF] = useState({ business_name: '', waba_id: '', phone_number_id: '', access_token: '', pin: '' });
  const [error, setError] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = useMutation({
    mutationFn: () => connectNumber(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v))),
    onSuccess: () => { setF({ business_name: '', waba_id: '', phone_number_id: '', access_token: '', pin: '' }); onDone(); },
    onError: (e) => setError(e.message),
  });
  return (
    <Card title="Connect by hand">
      <form className="stack" onSubmit={(e) => { e.preventDefault(); setError(''); save.mutate(); }} noValidate>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Field label="Business name (optional)" value={f.business_name} onChange={set('business_name')} maxLength={120} autoComplete="off" />
        <Field label="WhatsApp Business Account id" hint="Meta Business settings, WhatsApp accounts." value={f.waba_id} onChange={set('waba_id')} inputMode="numeric" autoComplete="off" />
        <Field label="Phone number id" hint="Meta app, WhatsApp, API setup. It is not the phone number." value={f.phone_number_id} onChange={set('phone_number_id')} inputMode="numeric" autoComplete="off" />
        <Field label="Access token" hint="A permanent System User token with whatsapp_business_messaging and whatsapp_business_management. Stored encrypted and never shown again." type="password" value={f.access_token} onChange={set('access_token')} autoComplete="off" />
        <Field label="6 digit PIN (only for a new number)" value={f.pin} onChange={set('pin')} inputMode="numeric" maxLength={6} autoComplete="off" />
        <div className="of-actions"><Button type="submit" disabled={save.isPending}>{save.isPending ? 'Checking with Meta' : 'Connect number'}</Button></div>
      </form>
    </Card>
  );
}

export default function NumbersTab() {
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const config = useQuery({ queryKey: ['wa-bsp-config'], queryFn: getSignupConfig });
  const q = useQuery({ queryKey: ['wa-connections'], queryFn: listConnections });
  const reload = () => { setError(''); qc.invalidateQueries({ queryKey: ['wa-connections'] }); };
  const act = useMutation({ mutationFn: ({ fn }) => fn(), onSuccess: reload, onError: (e) => setError(e.message) });
  if (q.isPending || config.isPending) return <ScreenSkeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const run = (fn) => act.mutate({ fn });
  return (
    <div className="stack">
      <p className="inline-note" role="note">Connect your own WhatsApp Business number. Your rent reminders, receipts and login links then go from it, using templates approved in your own WhatsApp account. A template that is not approved there still goes from the CrawlUP number. Replies and button taps on your number are not handled by the CrawlUP bot.</p>
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      {q.data.connections.length === 0 ? <EmptyState icon="message" title="No number connected" text="Messages go from the CrawlUP number. The developer API needs a number of your own." /> : null}
      {q.data.connections.map((c) => (
        <Card key={c.public_id} title={c.business_name} action={<span className={`occ-chip ${STATE[c.status][1]}`}>{STATE[c.status][0]}</span>}>
          <div className="stack" style={{ gap: 10 }}>
            <p className="wh-body wrap-any">{c.display_phone_number || c.phone_number_id}{c.is_default ? ' · Default for sending' : ''}</p>
            <p className="muted wh-small wrap-any">Phone number id {c.phone_number_id} · Quality {c.quality_rating || 'not rated'} · Limit {c.messaging_limit_tier || 'not reported'}</p>
            {c.status !== 'disconnected' && !c.webhook_subscribed ? <p className="inline-error">Meta did not accept the webhook subscription, so delivery statuses may not arrive. Check the token’s permissions and connect again.</p> : null}
            {c.status !== 'disconnected' ? (
              <div className="of-actions">
                {c.status === 'pending' ? <Button disabled={act.isPending} onClick={() => { const pin = window.prompt('6 digit two step verification PIN for this number'); if (pin) run(() => registerConnection(c.public_id, pin.trim())); }}>Register number</Button> : null}
                {c.status === 'connected' && !c.is_default ? <Button variant="ghost" disabled={act.isPending} onClick={() => run(() => makeDefaultConnection(c.public_id))}>Make default</Button> : null}
                <Button variant="ghost" disabled={act.isPending} onClick={() => run(() => refreshConnection(c.public_id))}>Refresh from Meta</Button>
                <Button variant="ghost" disabled={act.isPending} onClick={() => { if (window.confirm('Disconnect this number? The API stops sending from it at once.')) run(() => disconnectConnection(c.public_id)); }}>Disconnect</Button>
              </div>
            ) : null}
          </div>
        </Card>
      ))}
      {config.data && config.data.embedded_signup ? <EmbeddedSignup config={config.data} onDone={reload} onError={setError} /> : null}
      <ManualForm onDone={reload} />
    </div>
  );
}
