import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

// The UPI QR for a upi:// link, drawn in the browser. If it cannot be drawn the caller shows the UPI id instead (onFail).
export default function QrCode({ value, size = 220, onFail }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    let live = true;
    setSrc(null);
    QRCode.toDataURL(value, { width: size, margin: 1, errorCorrectionLevel: 'M' }).then((url) => { if (live) setSrc(url); }).catch(() => { if (live && onFail) onFail(); });
    return () => { live = false; };
  }, [value, size, onFail]);
  if (!src) return <div className="skeleton" style={{ width: size, height: size, maxWidth: '100%' }} aria-hidden="true" />;
  return <img src={src} width={size} height={size} alt="UPI QR code" style={{ maxWidth: '100%', height: 'auto', borderRadius: 12, background: '#fff' }} />;
}
