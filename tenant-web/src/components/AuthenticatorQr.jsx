import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

// The QR code of an authenticator app setup, with the key to type by hand when scanning is not possible.
export default function AuthenticatorQr({ uri, secret, size = 200 }) {
  const [src, setSrc] = useState('');
  const [showKey, setShowKey] = useState(false);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(uri, { width: size, margin: 1 }).then((u) => { if (live) setSrc(u); }).catch(() => { if (live) setSrc(''); });
    return () => { live = false; };
  }, [uri, size]);
  return (
    <div className="stack" style={{ alignItems: 'center' }}>
      {src ? <img src={src} width={size} height={size} alt="Authenticator QR code" style={{ maxWidth: '100%', height: 'auto', background: '#fff', borderRadius: 12, padding: 6 }} /> : <p className="muted">Making the QR code</p>}
      <button type="button" className="link-btn" onClick={() => setShowKey((v) => !v)}>{showKey ? 'Hide the key' : "Can't scan? Enter the key by hand"}</button>
      {showKey ? <code className="wrap-any" style={{ textAlign: 'center', letterSpacing: 2 }}>{secret}</code> : null}
    </div>
  );
}
