import { useState } from 'react';
import { whatsappUrl } from '../lib/receipt.js';
import Button from './Button.jsx';
import Icon from './Icon.jsx';

// The sign in password of a tenant, shown ONCE right after it is made (the server keeps only a hash). Copy it, or share the invite text.
export default function SharedPassword({ phone, password, text, onRegenerate, busy = false }) {
  const [note, setNote] = useState('');
  async function copy(value, what) {
    try { await navigator.clipboard.writeText(value); setNote(`${what} copied.`); } catch { setNote('Copy was blocked by the browser. Select it and copy by hand.'); }
  }
  return (
    <div className="stack shared-pw" aria-live="polite">
      <span className="group-label">Password to share (shown once)</span>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <input className="input" readOnly aria-label="Password to share" value={password} onFocus={(e) => e.target.select()} style={{ maxWidth: 200, fontFamily: 'monospace', letterSpacing: 1 }} />
        <Button variant="ghost" onClick={() => copy(password, 'Password')}><Icon name="check" size={18} />Copy</Button>
      </div>
      <p className="muted" style={{ fontSize: 14 }}>The tenant signs in with their phone number and this password. It is not saved anywhere you can read it again, so copy it now or make a new one later.</p>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        {text ? <a className="btn accent" href={whatsappUrl(phone, text)} target="_blank" rel="noopener noreferrer"><Icon name="send" size={18} />Share on WhatsApp</a> : null}
        {text ? <Button variant="ghost" onClick={() => copy(text, 'Message')}>Copy message</Button> : null}
        {onRegenerate ? <Button variant="ghost" disabled={busy} onClick={onRegenerate}>New password</Button> : null}
      </div>
      {note ? <p className="inline-info" role="status">{note}</p> : null}
    </div>
  );
}
