import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRuntimeSettings, revealRuntimeSetting, saveRuntimeSettings, testRuntimeSetting } from './api.js';
import Button from '../components/Button.jsx';
import Card from '../components/Card.jsx';
import Badge from '../components/Badge.jsx';
import Switch from '../components/Switch.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const SOURCE = { database: 'Saved here', env: 'From .env', default: 'Default', unset: 'Not set' };

// One setting. Secrets show a mask, and "Show" asks the server for the real value (audited). Only edited rows are sent on Save.
function Row({ s, draft, onChange }) {
  const [shown, setShown] = useState(false);
  const [revealed, setRevealed] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const edited = draft !== undefined;
  const id = `rs-${s.key}`;

  async function toggle() {
    if (shown) { setShown(false); return; }
    if (!edited && s.has_value && revealed === null) {
      setBusy(true); setErr('');
      try { setRevealed((await revealRuntimeSetting(s.key)).value); } catch (e) { setErr(e.message); setBusy(false); return; }
      setBusy(false);
    }
    setShown(true);
  }

  const current = edited ? draft : (s.is_secret ? (shown && revealed !== null ? revealed : '') : s.value);
  return (
    <div className="rs-row">
      <div className="rs-head">
        <label htmlFor={id} className="rs-key">{s.key}</label>
        <span className="plat-badges">
          {s.is_public ? <Badge>Public</Badge> : null}
          {s.is_secret ? <Badge tone="pending">Secret</Badge> : null}
          <Badge tone={s.source === 'database' ? 'paid' : ''}>{SOURCE[s.source]}</Badge>
        </span>
      </div>
      <p className="muted rs-desc">{s.description}</p>
      {s.type === 'bool' ? (
        <Switch label={s.key === 'MAINTENANCE_MODE' ? 'Maintenance mode' : s.key} checked={(edited ? draft : s.value) === 'true'} onChange={(v) => onChange(s.key, v ? 'true' : 'false')} />
      ) : (
        <div className="rs-input">
          <input
            id={id}
            className="input"
            type={s.is_secret && !shown ? 'password' : 'text'}
            autoComplete="off" spellCheck="false"
            inputMode={s.type === 'int' ? 'numeric' : undefined}
            value={current}
            placeholder={s.is_secret && s.has_value && !edited ? s.masked : (s.default || '')}
            onChange={(e) => onChange(s.key, e.target.value)}
          />
          {s.is_secret ? <button type="button" className="btn ghost" onClick={toggle} disabled={busy} aria-pressed={shown}>{shown ? 'Hide' : 'Show'}</button> : null}
          {s.source === 'database' && !edited ? <button type="button" className="btn ghost" onClick={() => onChange(s.key, '')} title="Remove the saved value and fall back to .env or the default">Reset</button> : null}
        </div>
      )}
      {err ? <span className="field-error" role="alert">{err}</span> : null}
    </div>
  );
}

function TestButton({ target }) {
  const [res, setRes] = useState(null);
  const run = useMutation({ mutationFn: () => testRuntimeSetting(target), onSuccess: setRes, onError: (e) => setRes({ ok: false, message: e.message }) });
  return (
    <div className="rs-test">
      <Button variant="ghost" disabled={run.isPending} onClick={() => { setRes(null); run.mutate(); }}>{run.isPending ? 'Testing' : `Test ${target}`}</Button>
      {res ? <span className={res.ok ? 'rs-ok' : 'field-error'} role="status">{res.ok ? '✓ ' : '✕ '}{res.message}</span> : null}
    </div>
  );
}

export default function SettingsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['plat-runtime-settings'], queryFn: getRuntimeSettings, staleTime: 0 });
  const [drafts, setDrafts] = useState({});
  const [search, setSearch] = useState('');
  const [msg, setMsg] = useState(null);

  const save = useMutation({
    mutationFn: () => saveRuntimeSettings(Object.fromEntries(Object.entries(drafts).map(([k, v]) => [k, v === '' ? null : v]))),
    onSuccess: (r) => { qc.setQueryData(['plat-runtime-settings'], r.settings); setDrafts({}); setMsg({ ok: true, text: `Saved ${r.saved.length} setting${r.saved.length === 1 ? '' : 's'}. Applied now, no restart needed.` }); },
    onError: (e) => setMsg({ ok: false, text: e.message }),
  });

  const needle = search.trim().toLowerCase();
  const groups = useMemo(() => (q.data ? q.data.categories : []).map((c) => ({
    ...c, settings: c.settings.filter((s) => !needle || `${s.key} ${s.description} ${c.label}`.toLowerCase().includes(needle)),
  })).filter((c) => c.settings.length > 0), [q.data, needle]);

  if (q.isLoading) return <ScreenSkeleton />;
  if (q.isError) return <ErrorState title="Could not load settings" error={q.error} onRetry={q.refetch} />;

  const changes = Object.keys(drafts).length;
  const setDraft = (key, v) => { setMsg(null); setDrafts((d) => ({ ...d, [key]: v })); };
  const tests = { whatsapp: 'whatsapp', observability: 'sentry', email: 'smtp' };

  return (
    <div className="stack plat-stack">
      <div className="row plat-head" style={{ justifyContent: 'space-between' }}>
        <h1 style={{ fontSize: 22 }}>System settings</h1>
        <input className="input rs-search" type="search" placeholder="Search settings" aria-label="Search settings" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <p className="muted">Stored encrypted in the database and applied the moment you save. The database login and the encryption key stay in .env. A blank value falls back to .env, then to the default.</p>
      {groups.length === 0 ? <Card><p className="muted">No setting matches that search.</p></Card> : null}
      {groups.map((c) => (
        <Card key={c.key}>
          <h2 style={{ fontSize: 17, marginBottom: 8 }}>{c.label}</h2>
          {c.settings.map((s) => <Row key={s.key} s={s} draft={drafts[s.key]} onChange={setDraft} />)}
          {tests[c.key] ? <TestButton target={tests[c.key]} /> : null}
          {c.key === 'observability' ? <TestButton target="slack" /> : null}
        </Card>
      ))}
      <div className="rs-savebar" role="region" aria-label="Save settings">
        <span role="status" className={msg ? (msg.ok ? 'rs-ok' : 'field-error') : 'muted'}>{msg ? msg.text : changes ? `${changes} unsaved change${changes === 1 ? '' : 's'}` : 'No changes'}</span>
        <span className="row" style={{ gap: 8 }}>
          {changes ? <Button variant="ghost" onClick={() => { setDrafts({}); setMsg(null); }}>Discard</Button> : null}
          <Button disabled={!changes || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving' : 'Save'}</Button>
        </span>
      </div>
    </div>
  );
}
