import { useRef, useState } from 'react';
import Icon from './Icon.jsx';

const IMAGES = 'image/jpeg,image/png,image/webp';
export const LOW_CONFIDENCE = 0.6;

// A drop zone and a button in one: drop a file, or tap to pick one (on a phone "camera" opens the camera). It only hands the file to
// onFile; the caller scans it and shows the result. While busy it says Scanning and takes no second file.
export default function ScanDrop({ label, hint, busy = false, pdf = false, camera = false, disabled = false, onFile, testId = 'scan-drop' }) {
  const input = useRef(null);
  const [over, setOver] = useState(false);
  const accept = pdf ? `${IMAGES},application/pdf` : IMAGES;
  const take = (file) => { if (file && !busy && !disabled) onFile(file); };
  return (
    <div
      className={`scan-drop${over ? ' over' : ''}${busy ? ' busy' : ''}`}
      onDragOver={(e) => { e.preventDefault(); if (!disabled) setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files && e.dataTransfer.files[0]); }}
    >
      <input
        ref={input} data-testid={testId} className="sr-only" type="file" accept={accept} tabIndex={-1} aria-label={label}
        {...(camera ? { capture: 'environment' } : {})}
        onChange={(e) => { take(e.target.files && e.target.files[0]); e.target.value = ''; }}
      />
      {busy ? (
        <div className="scan-busy" role="status" aria-live="polite"><div className="spinner small" /><span>Scanning</span></div>
      ) : (
        <button type="button" className="scan-btn" disabled={disabled} onClick={() => input.current && input.current.click()}>
          <Icon name="camera" size={20} />
          <span className="wrap-any">{label}</span>
        </button>
      )}
      {hint ? <span className="muted scan-hint">{hint}</span> : null}
    </div>
  );
}

// The result of reading a payment screenshot. The owner still confirms: this is a badge, never an approval.
// Green: UTR and amount agree. Amber: the amount differs. Red: the UTR is already used.
export function PaymentBadge({ scan }) {
  if (!scan || scan.ocr_available === false) return null;
  if (scan.duplicate) return <span className="badge overdue scan-badge" data-testid="scan-badge" role="status">Duplicate UTR: already used</span>;
  if (scan.amount_match === 'mismatch') return <span className="badge pending scan-badge" data-testid="scan-badge" role="status">Amount differs from what is due</span>;
  if (scan.amount_match === 'match' && scan.utr_number) return <span className="badge scan-badge ok" data-testid="scan-badge" role="status">UTR and amount matched</span>;
  return <span className="badge pending scan-badge" data-testid="scan-badge" role="status">Read, please check the values</span>;
}

// The OCR answer is never hidden when it is unsure.
export function LowConfidence({ confidence, extra }) {
  const c = confidence && typeof confidence.overall === 'number' ? confidence.overall : null;
  if (c === null || c >= LOW_CONFIDENCE) return extra || null;
  return <p className="inline-warn" role="note" data-testid="scan-low">The picture was hard to read ({Math.round(c * 100)} percent sure). Check every value before you save.</p>;
}

export const SCAN_DOWN = 'The scan is not available right now. Type the values yourself.';
export const SCAN_UNREAD = 'Nothing could be read from this picture. Type the values yourself.';
