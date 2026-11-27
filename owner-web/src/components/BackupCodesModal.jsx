import { useEffect, useRef, useState } from 'react';
import Button from './Button.jsx';
import Icon from './Icon.jsx';

// Shows the 8 recovery codes once. It can not be dismissed (no X, no Escape, no tap outside): Continue unlocks only after the person
// ticks that the codes are saved, because the server keeps nothing but hashes and can never show them again.
export default function BackupCodesModal({ codes, onDone, doneLabel = 'Continue' }) {
  const [saved, setSaved] = useState(false);
  const [note, setNote] = useState('');
  const ref = useRef(null);
  const text = codes.join('\n');

  useEffect(() => {
    const first = ref.current && ref.current.querySelector('button');
    if (first) first.focus();
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setNote('Copied. Paste them somewhere safe.');
    } catch {
      setNote('Could not copy. Use Download instead, or write the codes down.');
    }
  }

  function download() {
    const body = `CrawlUP recovery codes\nEach code works once. Keep this file somewhere safe.\n\n${text}\n`;
    const url = URL.createObjectURL(new Blob([body], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'crawlup-recovery-codes.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    setNote('Downloaded.');
  }

  return (
    <div className="sheet-backdrop dlg-backdrop">
      <div className="sheet dlg" role="dialog" aria-modal="true" aria-labelledby="backup-codes-title" ref={ref}>
        <h2 id="backup-codes-title" style={{ fontSize: 18 }}>Save your 8 recovery backup codes</h2>
        <p className="muted" style={{ fontSize: 14, margin: '6px 0 10px' }}>
          If you lose your phone, each code logs you in once instead of the app code. They are shown only now.
        </p>
        <ul style={{ listStyle: 'none', margin: 0, padding: 12, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, background: 'var(--surface-2, #F5F8FE)', borderRadius: 12 }} aria-label="Recovery codes">
          {codes.map((c) => <li key={c}><code style={{ fontSize: 17, letterSpacing: 1.5, fontWeight: 600 }}>{c}</code></li>)}
        </ul>
        <div className="row" style={{ gap: 8, margin: '12px 0 4px', flexWrap: 'wrap' }}>
          <Button type="button" variant="ghost" onClick={copy}>Copy all</Button>
          <Button type="button" variant="ghost" onClick={download}><Icon name="download" size={18} />Download .txt</Button>
        </div>
        {note ? <p className="muted" role="status" style={{ fontSize: 13 }}>{note}</p> : null}
        <label className="imp-check">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
          <span>I have saved these codes safely</span>
        </label>
        <Button type="button" block disabled={!saved} onClick={onDone}>{doneLabel}</Button>
      </div>
    </div>
  );
}
