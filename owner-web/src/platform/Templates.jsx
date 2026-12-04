import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  activateTemplateVersion, createMessageTemplate, deleteMessageTemplate, deleteTemplateVersion, listMessageTemplates, saveTemplateDraft,
  submitTemplateVersion, syncAllMessageTemplates, syncTemplateVersion,
} from './api.js';
import Button from '../components/Button.jsx';
import Card from '../components/Card.jsx';
import Badge from '../components/Badge.jsx';
import Field from '../components/Field.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { Dialog } from '../components/Dialog.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

// Platform > Message templates. Every place in the app that sends WhatsApp content is a "hook"; its templates are written here, sent to Meta, checked,
// and activated. Editing an approved template makes a new version: the live one keeps sending until the new one is approved and activated.

const STATUS = {
  NONE: ['Not sent to Meta', ''],
  PENDING: ['Waiting for Meta', 'pending'],
  APPROVED: ['Approved', 'paid'],
  REJECTED: ['Rejected', 'overdue'],
};
const statusBadge = (v) => { const [label, tone] = STATUS[v.meta_status] || [v.meta_status, '']; return <Badge tone={tone}>{label}</Badge>; };

// The text with each {{chip}} replaced by the sample, for the preview bubble.
const preview = (hook, body) => String(body || '').replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (_m, k) => { const v = hook.variables.find((x) => x.key === k); return v ? v.sample : `{{${k}}}`; });

function VersionRow({ t, v, hook, live, onChange }) {
  const [err, setErr] = useState('');
  const act = useMutation({
    mutationFn: ({ kind }) => (kind === 'submit' ? submitTemplateVersion(t.public_id, v.public_id)
      : kind === 'sync' ? syncTemplateVersion(t.public_id, v.public_id)
      : kind === 'activate' ? activateTemplateVersion(t.public_id, v.public_id)
      : deleteTemplateVersion(t.public_id, v.public_id)),
    onSuccess: () => { setErr(''); onChange(); },
    onError: (e) => setErr(e.message),
  });
  const run = (kind) => act.mutate({ kind });
  const isMeta = hook.kind === 'meta';
  return (
    <div className={`mt-ver${live ? ' live' : ''}`}>
      <div className="mt-head">
        <strong>Version {v.version_no}{live ? ' (live)' : ''}</strong>
        <span className="mt-meta">{isMeta ? statusBadge(v) : <Badge tone={live ? 'paid' : ''}>{live ? 'Live' : 'Not live'}</Badge>}{v.language ? <span>{v.language}</span> : null}</span>
      </div>
      {v.meta_name ? <span className="mt-name">{v.meta_name}</span> : null}
      {v.meta_status === 'REJECTED' && v.meta_reason ? <p className="field-error" role="alert">Meta said: {v.meta_reason}. Edit the text and save, that makes a new version to send again.</p> : null}
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        {isMeta && !hook.locked && v.meta_status === 'NONE' ? <Button disabled={act.isPending} onClick={() => run('submit')}>Submit to Meta</Button> : null}
        {isMeta && v.meta_name && v.meta_status !== 'NONE' ? <Button variant="ghost" disabled={act.isPending} onClick={() => run('sync')}>Check status</Button> : null}
        {isMeta && v.meta_name && v.meta_status === 'NONE' && hook.locked ? <Button variant="ghost" disabled={act.isPending} onClick={() => run('sync')}>Check status</Button> : null}
        {!live && !hook.locked && (!isMeta || v.meta_status === 'APPROVED') ? <Button disabled={act.isPending} onClick={() => run('activate')}>Make live</Button> : null}
        {!live ? <Button variant="ghost" disabled={act.isPending} onClick={() => { if (window.confirm('Discard this version?')) run('delete'); }}>Discard</Button> : null}
      </div>
      {err ? <p className="field-error" role="alert">{err}</p> : null}
    </div>
  );
}

function Editor({ t, hook, onClose, onChange }) {
  const working = t.draft || t.latest || t.active;
  const [body, setBody] = useState(working.body);
  const [button, setButton] = useState(working.button_text || '');
  const [language, setLanguage] = useState(working.language || 'en');
  const [category, setCategory] = useState(working.meta_category || 'UTILITY');
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(false);
  const ta = useRef(null);
  useEffect(() => { setBody(working.body); setButton(working.button_text || ''); setLanguage(working.language || 'en'); setCategory(working.meta_category || 'UTILITY'); }, [working.public_id, working.body]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => saveTemplateDraft(t.public_id, { body, ...(hook.button ? { button_text: button } : {}), language, ...(hook.kind === 'meta' ? { meta_category: category } : {}) }),
    onSuccess: () => { setErr(''); setSaved(true); onChange(); },
    onError: (e) => { setSaved(false); setErr(e.message); },
  });
  const del = useMutation({ mutationFn: () => deleteMessageTemplate(t.public_id), onSuccess: () => { onChange(); onClose(); }, onError: (e) => setErr(e.message) });
  const insert = (key) => {
    const el = ta.current; const chip = `{{${key}}}`;
    if (!el) { setBody((b) => b + chip); return; }
    const a = el.selectionStart; const z = el.selectionEnd;
    setBody((b) => b.slice(0, a) + chip + b.slice(z));
    setSaved(false);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + chip.length, a + chip.length); });
  };
  const changed = body !== working.body || (hook.button && button !== (working.button_text || '')) || language !== working.language || (hook.kind === 'meta' && category !== working.meta_category);
  return (
    <Dialog title={t.label} onClose={onClose} busy={save.isPending}>
      <div className="stack">
        <p className="muted" style={{ fontSize: 14 }}>{hook.help}</p>
        <div className="mt-vers">
          {t.versions.map((v) => <VersionRow key={v.public_id} t={t} v={v} hook={hook} live={t.active && t.active.public_id === v.public_id && t.is_live} onChange={onChange} />)}
        </div>
        {hook.locked ? <p className="muted">This template is fixed by Meta. You can only check its status.</p> : (
          <>
            <strong>{t.draft ? `Edit draft (version ${t.draft.version_no})` : 'Write a new version'}</strong>
            <div>
              <span className="group-label">Insert a variable</span>
              <div className="mt-chips">{hook.variables.map((x) => <button key={x.key} type="button" className="mt-chip" title={x.label} onClick={() => insert(x.key)}>{`{{${x.key}}}`}</button>)}</div>
            </div>
            <textarea ref={ta} className="mt-textarea" aria-label="Message text" value={body} maxLength={1024} onChange={(e) => { setBody(e.target.value); setSaved(false); }} />
            <span className="muted" style={{ fontSize: 13 }}>{body.length}/1024. Meta needs a word before the first variable and after the last, and words between two variables. No passwords, UPI ids or bank details in a utility template.</span>
            {hook.button ? (
              <Field label={`Button text (${hook.button.type === 'URL' ? 'opens a link' : 'quick reply'})`} hint={hook.button.url ? `The link is fixed: ${hook.button.url}` : 'The tap is answered by the app.'} maxLength={25} value={button} onChange={(e) => { setButton(e.target.value); setSaved(false); }} />
            ) : null}
            <div className="plat-cols">
              <Field label="Language code" hint="en, en_US, te ..." maxLength={10} value={language} onChange={(e) => { setLanguage(e.target.value); setSaved(false); }} />
              {hook.kind === 'meta' ? (
                <Field label="Meta category">{(p) => <select {...p} className="input" value={category} onChange={(e) => { setCategory(e.target.value); setSaved(false); }}><option value="UTILITY">Utility</option><option value="MARKETING">Marketing</option></select>}</Field>
              ) : null}
            </div>
            <div>
              <span className="group-label">Preview</span>
              <div className="mt-bubble">{preview(hook, body)}{hook.button ? <div className="mt-bubble-btn">{button || hook.button.default_text}</div> : null}</div>
            </div>
            {err ? <p className="field-error" role="alert">{err}</p> : null}
            {saved ? <p className="rs-ok" role="status">Saved. Press Submit to Meta on the draft above.</p> : null}
            <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <Button onClick={() => save.mutate()} disabled={save.isPending || !changed}>{save.isPending ? 'Saving' : 'Save as new draft'}</Button>
              <Button variant="ghost" onClick={onClose}>Close</Button>
              {!t.is_live ? <Button variant="ghost" disabled={del.isPending} onClick={() => { if (window.confirm('Delete this template and its versions? Approved ones are removed from Meta too.')) del.mutate(); }}>Delete template</Button> : null}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

function NewDialog({ hooks, onClose, onDone }) {
  const choices = hooks.filter((h) => !h.locked);
  const [hookKey, setHookKey] = useState(choices[0] ? choices[0].key : '');
  const [label, setLabel] = useState('');
  const [err, setErr] = useState('');
  const make = useMutation({ mutationFn: () => createMessageTemplate({ hook_key: hookKey, ...(label.trim() ? { label: label.trim() } : {}) }), onSuccess: (r) => onDone(r.template), onError: (e) => setErr(e.message) });
  const hook = choices.find((h) => h.key === hookKey);
  return (
    <Dialog title="New template" onClose={onClose} busy={make.isPending}>
      <div className="stack">
        <Field label="Where will it be used?">{(p) => <select {...p} className="input" value={hookKey} onChange={(e) => setHookKey(e.target.value)}>{choices.map((h) => <option key={h.key} value={h.key}>{h.label}</option>)}</select>}</Field>
        {hook ? <p className="muted" style={{ fontSize: 14 }}>{hook.help}</p> : null}
        <Field label="Name (only you see it)" maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} />
        {err ? <p className="field-error" role="alert">{err}</p> : null}
        <div className="row" style={{ gap: 8 }}>
          <Button onClick={() => make.mutate()} disabled={make.isPending || !hookKey}>{make.isPending ? 'Making' : 'Create'}</Button>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </div>
    </Dialog>
  );
}

export default function TemplatesPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['plat-templates'], queryFn: listMessageTemplates });
  const [editing, setEditing] = useState(null);   // template public_id
  const [making, setMaking] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['plat-templates'] });
  const syncAll = useMutation({ mutationFn: syncAllMessageTemplates, onSuccess: refresh });
  const hooks = q.data ? q.data.hooks : [];
  const byKey = useMemo(() => new Map(hooks.map((h) => [h.key, h])), [hooks]);
  if (q.isPending) return <ScreenSkeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const all = q.data.groups.flatMap((g) => g.templates);
  const current = editing ? all.find((t) => t.public_id === editing) : null;
  return (
    <div className="stack plat-stack">
      <h1 style={{ fontSize: 22 }}>Message templates</h1>
      <p className="muted">Every WhatsApp message the app sends from a template, by use. Write the wording, send it to Meta, check the status, and make it live. Editing an approved template makes a new version: the live one keeps sending until the new one is approved and you make it live.</p>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <Button onClick={() => setMaking(true)}>New template</Button>
        <Button variant="ghost" disabled={syncAll.isPending || !q.data.meta_ready} onClick={() => syncAll.mutate()}>{syncAll.isPending ? 'Checking' : 'Check all with Meta'}</Button>
        {!q.data.meta_ready ? <span className="field-error">WhatsApp is not set up (Platform &gt; Settings: access token and WABA id).</span> : null}
        {syncAll.data ? <span className="muted" role="status">Checked {syncAll.data.checked}, found {syncAll.data.found} at Meta.</span> : null}
        {syncAll.isError ? <span className="field-error" role="alert">{syncAll.error.message}</span> : null}
      </div>
      {q.data.groups.map((g) => (
        <Card key={g.key} title={g.label}>
          {g.templates.length === 0 ? <p className="muted">Nothing here.</p> : g.templates.map((t) => {
            const h = byKey.get(t.hook_key);
            const v = t.active;
            return (
              <div key={t.public_id} className="mt-row">
                <div className="mt-head">
                  <span className="mt-title">{t.label}</span>
                  <Button variant="ghost" onClick={() => setEditing(t.public_id)}>{h && h.locked ? 'View' : 'Edit'}</Button>
                </div>
                <div className="mt-meta">
                  <Badge tone={t.is_live ? 'paid' : ''}>{t.is_live ? 'Live' : 'Not live'}</Badge>
                  <span>{h ? h.label : t.hook_key}</span>
                  {v && h && h.kind === 'meta' ? statusBadge(v) : null}
                  {v && v.meta_name ? <span className="mt-name">{v.meta_name}</span> : null}
                  {t.draft ? <Badge tone="pending">Draft v{t.draft.version_no}</Badge> : null}
                  {t.seeded_unsent ? <span>Not sent to Meta yet, or press Check all to read its status.</span> : null}
                </div>
                {t.versions.some((x) => x.meta_status === 'REJECTED' && x.meta_reason) ? <p className="field-error">Meta rejected a version: {t.versions.find((x) => x.meta_status === 'REJECTED').meta_reason}</p> : null}
              </div>
            );
          })}
        </Card>
      ))}
      {making ? <NewDialog hooks={hooks} onClose={() => setMaking(false)} onDone={(t) => { setMaking(false); refresh(); setEditing(t.public_id); }} /> : null}
      {current && byKey.get(current.hook_key) ? <Editor key={current.public_id} t={current} hook={byKey.get(current.hook_key)} onClose={() => setEditing(null)} onChange={refresh} /> : null}
    </div>
  );
}
