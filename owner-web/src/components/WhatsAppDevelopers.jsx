import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createApiKey, gatewayUrl, listApiKeys, revokeApiKey, sendTest } from '../api/whatsappBsp.js';
import { formatIstDay, formatIstTime } from '../lib/datetime.js';
import Card from './Card.jsx';
import Button from './Button.jsx';
import Field from './Field.jsx';
import Chip from './Chip.jsx';
import ChipRow from './ChipRow.jsx';
import ErrorState from './ErrorState.jsx';
import { ScreenSkeleton } from './Spinner.jsx';

const LANGS = [{ key: 'curl', label: 'curl' }, { key: 'node', label: 'Node.js' }, { key: 'python', label: 'Python' }];
const shellQuote = (s) => `'${s.replace(/'/g, "'\\''")}'`;

function snippet(lang, url, body) {
  const json = JSON.stringify(body, null, 2);
  if (lang === 'node') {
    return `const res = await fetch('${url}', {\n  method: 'POST',\n  headers: {\n    Authorization: \`Bearer \${process.env.CRAWLUP_API_KEY}\`,\n    'Content-Type': 'application/json',\n  },\n  body: JSON.stringify(${json.replace(/\n/g, '\n  ')}),\n});\nconsole.log(res.status, await res.json());`;
  }
  if (lang === 'python') {
    return `import json, os, requests\n\npayload = json.loads(r"""${json}""")\n\nres = requests.post(\n    "${url}",\n    headers={"Authorization": f"Bearer {os.environ['CRAWLUP_API_KEY']}"},\n    json=payload,\n    timeout=15,\n)\nprint(res.status_code, res.json())`;
  }
  return `curl -X POST ${shellQuote(url)} \\\n  -H "Authorization: Bearer $CRAWLUP_API_KEY" \\\n  -H 'Content-Type: application/json' \\\n  -d ${shellQuote(json)}`;
}

function Copy({ text, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  return <Button variant="ghost" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 2000); } catch { /* clipboard blocked: the text is on screen */ } }}>{done ? 'Copied' : label}</Button>;
}

function Playground({ newKey }) {
  const [to, setTo] = useState('919876543210');
  const [type, setType] = useState('template');
  const [name, setName] = useState('order_update');
  const [language, setLanguage] = useState('en');
  const [values, setValues] = useState('Asha, 5000');
  const [button, setButton] = useState('');
  const [text, setText] = useState('Hello from my server');
  const [lang, setLang] = useState('curl');
  const [key, setKey] = useState('');
  const [result, setResult] = useState('');

  const list = values.split(',').map((v) => v.trim()).filter(Boolean);
  const body = type === 'template'
    ? { to, type, template: { name, language, ...(list.length ? { body: list } : {}), ...(button ? { buttons: [{ index: 0, type: 'url', value: button }] } : {}) } }
    : type === 'text' ? { to, type, text: { body: text } }
      : { to, type, interactive: { type: 'button', body: { text }, action: { buttons: [{ type: 'reply', reply: { id: 'yes', title: 'Yes' } }] } } };
  const code = snippet(lang, gatewayUrl(), body);
  const useKey = (key || newKey || '').trim();
  const send = useMutation({
    mutationFn: () => sendTest(useKey, body),
    onSuccess: (r) => setResult(`HTTP ${r.status}\n${JSON.stringify(r.data, null, 2)}`),
    onError: () => setResult('Could not reach the server.'),
  });

  return (
    <Card title="Live playground">
      <div className="stack">
        <Field label="To (with country code)" value={to} onChange={(e) => setTo(e.target.value)} inputMode="numeric" />
        <Field label="Message type">{(p) => <select {...p} className="input" value={type} onChange={(e) => setType(e.target.value)}><option value="template">Template</option><option value="text">Text (inside the 24 hour window)</option><option value="interactive">Buttons (inside the 24 hour window)</option></select>}</Field>
        {type === 'template' ? (
          <>
            <Field label="Approved template name" value={name} onChange={(e) => setName(e.target.value)} />
            <Field label="Template language" value={language} onChange={(e) => setLanguage(e.target.value)} />
            <Field label="Body values, in order, separated by commas" value={values} onChange={(e) => setValues(e.target.value)} />
            <Field label="Button link ending (optional)" value={button} onChange={(e) => setButton(e.target.value)} />
          </>
        ) : <Field label="Message" value={text} onChange={(e) => setText(e.target.value)} />}
        <ChipRow role="tablist" aria-label="Code language">{LANGS.map((l) => <Chip key={l.key} active={lang === l.key} onClick={() => setLang(l.key)}>{l.label}</Chip>)}</ChipRow>
        <pre className="wh-code">{code}</pre>
        <div className="of-actions"><Copy text={code} label="Copy snippet" /></div>
        <Field label="API key for a test send" hint={newKey && !key ? 'The key you just made is used.' : 'Paste a key. It is sent only to your gateway and is not saved.'} type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
        <div className="of-actions"><Button disabled={!useKey || send.isPending} onClick={() => { setResult(''); if (window.confirm(`Send a real WhatsApp message to ${to}?`)) send.mutate(); }}>{send.isPending ? 'Sending' : 'Send test message'}</Button></div>
        {result ? <pre className="wh-code" role="status">{result}</pre> : null}
      </div>
    </Card>
  );
}

export default function DevelopersTab() {
  const qc = useQueryClient();
  const [label, setLabel] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const q = useQuery({ queryKey: ['wa-api-keys'], queryFn: listApiKeys });
  const reload = () => { setError(''); qc.invalidateQueries({ queryKey: ['wa-api-keys'] }); };
  const create = useMutation({ mutationFn: () => createApiKey(label.trim()), onSuccess: (r) => { setSecret(r.secret); setLabel(''); reload(); }, onError: (e) => setError(e.message) });
  const revoke = useMutation({ mutationFn: (id) => revokeApiKey(id), onSuccess: reload, onError: (e) => setError(e.message) });
  if (q.isPending) return <ScreenSkeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  return (
    <div className="stack">
      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      <Card title="API keys">
        <form className="stack" onSubmit={(e) => { e.preventDefault(); setError(''); create.mutate(); }} noValidate>
          <Field label="Name for the new key" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} autoComplete="off" />
          <div className="of-actions"><Button type="submit" disabled={create.isPending}>{create.isPending ? 'Making' : 'Generate key'}</Button></div>
        </form>
        {secret ? (
          <div className="stack" style={{ marginTop: 12 }}>
            <p className="inline-note">Copy this key now. It is not shown again. Keep it on your server, never in a web page or app.</p>
            <pre className="wh-code">{secret}</pre>
            <div className="of-actions"><Copy text={secret} label="Copy key" /></div>
          </div>
        ) : null}
        <ul className="wh-history">
          {q.data.keys.map((k) => (
            <li key={k.public_id}>
              <div className="wh-hrow"><strong className="wrap-any">{k.label}</strong><span className={`occ-chip ${k.is_active ? 'occupied' : 'vacant'}`}>{k.is_active ? 'Active' : 'Revoked'}</span></div>
              <span className="muted wh-small">{k.key_prefix}… · {k.last_used_at ? `Last used ${formatIstDay(k.last_used_at)}, ${formatIstTime(k.last_used_at)}` : 'Never used'}</span>
              {k.is_active ? <div className="of-actions"><Button variant="ghost" disabled={revoke.isPending} onClick={() => { if (window.confirm(`Revoke "${k.label}"? Anything using it stops working at once.`)) revoke.mutate(k.public_id); }}>Revoke</Button></div> : null}
            </li>
          ))}
        </ul>
      </Card>
      <Playground newKey={secret} />
      <p className="muted wh-small">A send answers 202 with message_id (the WhatsApp wamid). Follow it under Delivery reports. Each key can send up to 120 messages a minute.</p>
    </div>
  );
}
