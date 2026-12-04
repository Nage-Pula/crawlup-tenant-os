import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ConfirmDialog } from './Dialog.jsx';
import Field from './Field.jsx';
import { formatPaise } from '../lib/money.js';
import { useAuth } from '../state/AuthContext.jsx';
import { deleteStructureCascade, previewDeleteStructure } from '../api/records.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// What a delete will remove, in plain words, from the counts the delete-preview routes return.
export function ImpactList({ counts }) {
  if (!counts) return null;
  const lines = [];
  if (counts.tenancies > 0) lines.push(`${plural(counts.tenancies, 'tenancy', 'tenancies')}${counts.active_tenancies > 0 ? ` (${counts.active_tenancies} living there now)` : ''}`);
  if (counts.payments > 0) lines.push(`${plural(counts.payments, 'payment', 'payments')} worth ${formatPaise(counts.payments_paise)}`);
  if (counts.charges > 0) lines.push(`${plural(counts.charges, 'rent and charge entry', 'rent and charge entries')}`);
  if (counts.tickets > 0) lines.push(plural(counts.tickets, 'ticket', 'tickets'));
  if (lines.length === 0) return <p className="muted">Nothing else hangs off it.</p>;
  return (
    <ul className="del-impact" aria-label="What will be removed">
      {lines.map((l) => <li key={l}>{l}</li>)}
    </ul>
  );
}

// One confirmation for every delete: says what goes, takes an optional reason, and runs the delete. run(reason) may throw (the message
// shows in the dialog). onClose(true) after a successful delete, onClose(false) on cancel. loadPreview (optional) fills the impact list.
export default function DeleteRecordDialog({ title, confirmLabel = 'Delete', children, previewKey, loadPreview, run, onClose, fallback = null }) {
  const [reason, setReason] = useState('');
  const preview = useQuery({ queryKey: ['delete-preview', ...(previewKey || ['none'])], queryFn: loadPreview, enabled: Boolean(loadPreview), staleTime: 0, gcTime: 0 });
  return (
    <ConfirmDialog title={title} confirmLabel={confirmLabel} danger onCancel={onClose} onConfirm={() => run(reason)} fallback={fallback}>
      {children}
      {loadPreview ? (preview.isPending ? <p className="muted" aria-busy="true">Counting what will be removed</p> : preview.isError ? <p className="field-error" role="alert">{preview.error.message}</p> : <ImpactList counts={preview.data.counts} />) : null}
      <Field label="Reason (optional)" hint="Kept in the activity log." maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
    </ConfirmDialog>
  );
}

// Delete a property, floor, room or bed. The plain delete keeps the old rule (a unit that ever had a tenant is refused). When the server
// refuses for that reason and the person is the owner, the same window moves on to "delete it with everything inside": the tenancies,
// payments and charges are listed first, and the unit or bed ends up gone, not stuck.
// plain() makes the ordinary delete call; onDeleted() runs after either delete worked (refresh, leave the screen).
export function DeleteStructureDialog({ kind, id, name, title, confirmLabel, plain, onDeleted, fallback = null, onClose, children }) {
  const { user } = useAuth();
  const owner = Boolean(user && user.role === 'owner');
  const [mode, setMode] = useState('plain');
  const switching = useRef(false);
  if (mode === 'cascade') {
    return (
      <DeleteRecordDialog title={`Delete ${name} with everything inside?`} confirmLabel="Delete everything" previewKey={[kind, id]} loadPreview={() => previewDeleteStructure(kind, id)}
        onClose={onClose} run={async (reason) => { await deleteStructureCascade(kind, id, reason); await onDeleted(); }}>
        <p><strong>{name}</strong> has tenants in its history. Deleting it removes it together with all of this, for good. Every flat, room and bed involved becomes vacant or disappears, and dues are worked out again. It cannot be undone.</p>
        <p className="muted" style={{ fontSize: 14 }}>The tenants themselves stay on your tenants list. To keep the history instead, close this and mark it inactive.</p>
      </DeleteRecordDialog>
    );
  }
  return (
    <ConfirmDialog
      title={title} confirmLabel={confirmLabel} danger fallback={fallback}
      onCancel={(done) => { if (switching.current) { switching.current = false; setMode('cascade'); } else onClose(done); }}
      onConfirm={async () => {
        try { await plain(); } catch (err) {
          if (owner && err && err.status === 409 && /tenancy history/.test(err.message)) { switching.current = true; return; }
          throw err;
        }
        await onDeleted();
      }}
    >
      {children}
    </ConfirmDialog>
  );
}
