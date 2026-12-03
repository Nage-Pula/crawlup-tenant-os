import { useState } from 'react';
import { formatPaise } from '../lib/money.js';
import Button from './Button.jsx';
import Icon from './Icon.jsx';

// The reliable way to pay: the UPI id and the exact amount, big, with copy buttons, and the steps. The upi:// button is only a shortcut: some UPI
// apps (PhonePe, Google Pay) block links to a personal UPI id for security, which is the app's own check and not a fault here.
export default function ManualPay({ vpa, payee, amountPaise, uri, children }) {
  const [note, setNote] = useState('');
  async function copy(text, what) {
    try { await navigator.clipboard.writeText(text); setNote(`${what} copied.`); } catch { setNote('Copy was blocked. Select it and copy by hand.'); }
  }
  const rupees = amountPaise > 0 ? `${Math.floor(amountPaise / 100)}${amountPaise % 100 ? `.${String(amountPaise % 100).padStart(2, '0')}` : ''}` : '';
  return (
    <div className="stack manual-pay" style={{ width: '100%' }}>
      <div className="stack" style={{ gap: 4 }}>
        <span className="muted">Amount to pay</span>
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="num" style={{ fontSize: 28 }}>{amountPaise > 0 ? formatPaise(amountPaise) : 'Any amount'}</span>
          {amountPaise > 0 ? <Button variant="ghost" onClick={() => copy(rupees, 'Amount')}><Icon name="check" size={18} />Copy amount</Button> : null}
        </div>
      </div>
      <div className="stack" style={{ gap: 4 }}>
        <span className="muted">Pay to this UPI id{payee ? ` (${payee})` : ''}</span>
        <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
          <strong className="wrap-any" style={{ fontSize: 20 }}>{vpa}</strong>
          <Button onClick={() => copy(vpa, 'UPI id')}><Icon name="check" size={18} />Copy UPI id</Button>
        </div>
      </div>
      {note ? <p className="inline-note" role="status">{note}</p> : null}
      <ol className="muted" style={{ fontSize: 14, paddingLeft: 20, margin: 0, display: 'grid', gap: 4 }}>
        <li>Open your UPI app (PhonePe, Google Pay, Paytm or any other).</li>
        <li>Choose pay to a UPI id and paste the id above.</li>
        <li>Pay exactly {amountPaise > 0 ? formatPaise(amountPaise) : 'the amount you owe'}.</li>
        <li>Come back here and send the 12 digit UTR number below.</li>
      </ol>
      {children}
      {uri ? (
        <div className="stack" style={{ gap: 6 }}>
          <a className="btn ghost block" href={uri}>Try opening my UPI app</a>
          <p className="muted" style={{ fontSize: 14 }}>Some UPI apps may block this button for security and show a message about limits or risk. That is the UPI app, not this page. If it happens, pay manually with the UPI id above.</p>
        </div>
      ) : null}
    </div>
  );
}
