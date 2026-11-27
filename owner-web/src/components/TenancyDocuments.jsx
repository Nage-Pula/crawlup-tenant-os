import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getDocumentText, scanDocument } from '../api/ocr.js';
import { formatIstDay } from '../lib/datetime.js';
import Card from './Card.jsx';
import ScanDrop, { LowConfidence, SCAN_DOWN, SCAN_UNREAD } from './ScanDrop.jsx';

// The Documents area of a tenancy. An agreement or notice is read and its text saved, with Aadhaar, PAN and licence numbers
// masked to the last 4 before it is saved. The picture or PDF itself is not kept.
export default function TenancyDocuments({ tenancy }) {
  const qc = useQueryClient();
  const id = tenancy.public_id;
  const saved = useQuery({ queryKey: ['doc-text', id], queryFn: () => getDocumentText(id) });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [conf, setConf] = useState(null);
  const [preview, setPreview] = useState('');

  async function read(file) {
    setBusy(true); setNote(''); setConf(null); setPreview('');
    try {
      const res = await scanDocument(file, id);
      if (res.ocr_available === false) { setNote(SCAN_DOWN); return; }
      if (!res.saved) { setNote(SCAN_UNREAD); return; }
      setPreview(res.preview);
      setConf(res.confidence);
      setNote(`Text saved (${res.characters} characters). ID numbers are hidden except the last 4.`);
      await qc.invalidateQueries({ queryKey: ['doc-text', id] });
    } catch (err) {
      setNote(err.message || SCAN_DOWN);
    } finally {
      setBusy(false);
    }
  }

  const has = saved.data && saved.data.text;
  return (
    <Card title="Documents">
      <div className="stack">
        <ScanDrop label="Upload agreement or notice" pdf busy={busy} onFile={read} hint="A photo or PDF. The text is read and saved here." testId="scan-document-input" />
        {note ? <p className="inline-note scan-note" role="note" data-testid="scan-note">{note}</p> : null}
        <LowConfidence confidence={conf} />
        {preview ? <p className="doc-preview wrap-any muted" data-testid="doc-preview">{preview}</p> : null}
        {has ? <p className="muted scan-note" data-testid="doc-saved">Saved text from {formatIstDay(saved.data.saved_at)}, {saved.data.text.length} characters.</p> : (saved.isSuccess ? <p className="muted scan-note">No agreement text saved yet.</p> : null)}
      </div>
    </Card>
  );
}
