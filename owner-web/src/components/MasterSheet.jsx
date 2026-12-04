import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRentSheet, markSheetPaid, markSheetUnpaid, setSheetEntry } from '../api/ledgerSheet.js';
import { formatPaise, paiseToInput, parseRupees } from '../lib/money.js';
import { addMonthsYmd, formatMonthLong, todayIst } from '../lib/ist.js';
import { initials } from '../lib/initials.js';
import { useRefreshMoney } from '../state/useMoney.js';
import { ConfirmDialog, Dialog } from './Dialog.jsx';
import ConfigureColumns from './ConfigureColumns.jsx';
import Button from './Button.jsx';
import Field from './Field.jsx';
import Icon from './Icon.jsx';
import ErrorState from './ErrorState.jsx';
import { ScreenSkeleton } from './Spinner.jsx';

// What one tap on a pill does, in words, for the line under the sheet.
const say = (r) => `Recorded ${formatPaise(r.payment.amount_paise)}, receipt ${r.payment.receipt_no}.`;

function AmountDialog({ head, row, current, onSave, onClose }) {
  const [text, setText] = useState(current ? paiseToInput(current) : '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    const r = parseRupees(text, { allowZero: Boolean(current), label: 'amount' });
    if (r.error) { setError(r.error); return; }
    setBusy(true);
    setError('');
    try { await onSave(r.paise); onClose(); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  return (
    <Dialog title={`${head.label}, ${row.unit_label}`} onClose={onClose} busy={busy}>
      <form className="stack dlg-body" onSubmit={submit} noValidate>
        <Field label="Amount for this month (Rs)" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} error={error} autoComplete="off" hint={current ? 'Enter 0 to remove it. It can not go below what is already paid.' : undefined} />
        <Button type="submit" block disabled={busy}>{busy ? 'Saving' : 'Save amount'}</Button>
      </form>
    </Dialog>
  );
}

function Trend({ trend }) {
  const max = Math.max(1, ...trend.months.map((m) => m.billed_paise));
  return (
    <section className="ms-trend panel-card" aria-label="Trend over the last months">
      <div className="ms-trend-bars" role="img" aria-label={`Billed and collected for the last ${trend.months.length} months`}>
        {trend.months.map((m) => (
          <div className="ms-bar" key={m.month} title={`${m.month}: billed ${formatPaise(m.billed_paise)}, collected ${formatPaise(m.collected_paise)}`}>
            <span className="ms-bar-fill billed" style={{ height: `${Math.round((m.billed_paise / max) * 100)}%` }} />
            <span className="ms-bar-fill collected" style={{ height: `${Math.round((m.collected_paise / max) * 100)}%` }} />
            <span className="ms-bar-label">{m.month.slice(5)}</span>
          </div>
        ))}
      </div>
      <dl className="ms-avg">
        <div><dt>Monthly average billed</dt><dd className="num">{formatPaise(trend.average_billed_paise)}</dd></div>
        <div><dt>Monthly average collected</dt><dd className="num">{formatPaise(trend.average_collected_paise)}</dd></div>
        <div><dt>Average still pending</dt><dd className="num">{formatPaise(trend.average_pending_paise)}</dd></div>
      </dl>
    </section>
  );
}

export default function MasterSheet({ propertyId, propertyName, isOwner }) {
  const qc = useQueryClient();
  const refreshMoney = useRefreshMoney();
  const thisMonth = todayIst().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [note, setNote] = useState(null);
  const [configure, setConfigure] = useState(false);
  const [editing, setEditing] = useState(null);
  const [undo, setUndo] = useState(null);
  const [busyKey, setBusyKey] = useState('');

  const query = useQuery({ queryKey: ['rent-sheet', propertyId, month], queryFn: () => getRentSheet(propertyId, month, 6), retry: false });
  const after = async () => { await Promise.all([refreshMoney(), qc.invalidateQueries({ queryKey: ['rent-sheet'] })]); };

  const pay = useMutation({
    mutationFn: (body) => markSheetPaid(body),
    onMutate: (b) => setBusyKey(`${b.tenancy_id}|${b.head_id}`),
    onSuccess: async (r) => { setNote({ tone: 'ok', text: say(r) }); await after(); },
    onError: (e) => setNote({ tone: 'error', text: e.message }),
    onSettled: () => setBusyKey(''),
  });

  if (query.isPending) return <ScreenSkeleton />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  const s = query.data;
  const canNext = month < thisMonth;
  const fmt = (p) => formatPaise(p);

  function tap(row, col, cell) {
    setNote(null);
    if (cell.status === 'paid') { if (isOwner) setUndo({ row, col }); return; }
    if (cell.status === 'none') return;
    pay.mutate({ tenancy_id: row.tenancy_id, month, head_id: col.head_id });
  }

  return (
    <div className="stack ms-wrap">
      <div className="ms-bar-top">
        <div className="ms-month" role="group" aria-label="Month">
          <button type="button" className="icon-btn" aria-label="Previous month" onClick={() => setMonth(addMonthsYmd(`${month}-01`, -1).slice(0, 7))}><Icon name="chevronLeft" size={18} /></button>
          <strong>{formatMonthLong(`${month}-01`)}</strong>
          <button type="button" className="icon-btn" aria-label="Next month" disabled={!canNext} onClick={() => setMonth(addMonthsYmd(`${month}-01`, 1).slice(0, 7))}><Icon name="chevronRight" size={18} /></button>
        </div>
        {isOwner ? <Button variant="ghost" onClick={() => setConfigure(true)}><Icon name="settings" size={18} />Configure columns</Button> : null}
      </div>

      <div className="ms-totals" aria-label="Totals for the month">
        <div className="ms-total"><span className="label">Total billed</span><span className="num value">{fmt(s.totals.billed_paise)}</span></div>
        <div className="ms-total good"><span className="label">Collected</span><span className="num value">{fmt(s.totals.collected_paise)}</span></div>
        <div className="ms-total warn"><span className="label">Pending</span><span className="num value">{fmt(s.totals.pending_paise)}</span></div>
        {s.totals.prev_pending_paise > 0 ? <div className="ms-total warn"><span className="label">Earlier months pending</span><span className="num value">{fmt(s.totals.prev_pending_paise)}</span></div> : null}
      </div>

      <Trend trend={s.trend} />

      {note ? <div className={note.tone === 'ok' ? 'inline-note' : 'inline-error'} role={note.tone === 'ok' ? 'status' : 'alert'}>{note.text}</div> : null}

      {s.rows.length === 0 ? (
        <p className="muted">No one is staying in {propertyName || 'this property'} in {formatMonthLong(`${month}-01`)}.</p>
      ) : (
        <div className="ms-scroll" role="region" aria-label={`Master Sheet, ${formatMonthLong(`${month}-01`)}`} tabIndex={0}>
          <table className="ms-table">
            <thead>
              <tr>
                <th scope="col" className="ms-sticky">Unit and tenant</th>
                {s.columns.map((c) => <th scope="col" key={c.head_id}>{c.label}</th>)}
                {s.show_other ? <th scope="col">Other</th> : null}
                <th scope="col">Prev pending</th>
                <th scope="col">Total</th>
                <th scope="col">Balance due</th>
                <th scope="col"><span className="sr-only">Mark all paid</span></th>
              </tr>
            </thead>
            <tbody>
              {s.rows.map((row) => (
                <tr key={row.tenancy_id} className={row.status === 'ended' ? 'ended' : ''}>
                  <th scope="row" className="ms-sticky">
                    <Link to={`/tenants/${row.tenant.public_id}`} className="ms-unit">
                      <span className="avatar small" aria-hidden="true">{initials(row.tenant.name)}</span>
                      <span className="stack" style={{ gap: 0, minWidth: 0 }}>
                        <strong className="ellipsis" title={row.unit_label}>{row.unit_label}</strong>
                        <span className="ellipsis muted" title={row.tenant.name}>{row.tenant.name}</span>
                        <span className="ms-flags">
                          {row.tenant.is_primary_contact ? <span className="poc-badge">POC</span> : null}
                          <span className={`id-pill ${row.tenant.id_proof_status}`}>ID: {row.tenant.id_proof_status === 'verified' ? 'Verified' : row.tenant.id_proof_status === 'uploaded' ? 'Uploaded' : 'Pending'}</span>
                          {row.status === 'ended' ? <span className="muted">Moved out</span> : null}
                        </span>
                      </span>
                    </Link>
                  </th>
                  {s.columns.map((col) => {
                    const cell = row.cells[col.head_id];
                    const key = `${row.tenancy_id}|${col.head_id}`;
                    return (
                      <td key={col.head_id} className={`ms-cell ${cell.status}`}>
                        {cell.status === 'none' ? (
                          cell.editable ? (
                            <button type="button" className="ms-add" onClick={() => setEditing({ row, col, current: 0 })} aria-label={`Add ${col.label} for ${row.unit_label}`}>
                              + Add{cell.default_paise ? <span className="muted"> {fmt(cell.default_paise)}</span> : null}
                            </button>
                          ) : <span className="muted" aria-label="Nothing billed">-</span>
                        ) : (
                          <>
                            <span className="num ms-amt">{fmt(cell.amount_paise)}</span>
                            <button type="button" className={`ms-pill ${cell.status}`} disabled={busyKey === key || (cell.status === 'paid' && !isOwner)} onClick={() => tap(row, col, cell)}
                              aria-label={cell.status === 'paid' ? `${col.label} of ${row.unit_label} is paid${isOwner ? '. Tap to take it back' : ''}` : `Mark ${col.label} of ${row.unit_label} paid`}>
                              {busyKey === key ? '...' : cell.status === 'paid' ? '✓ Paid' : cell.status === 'partial' ? `Part, ${fmt(cell.outstanding_paise)} due` : 'Due'}
                            </button>
                            {cell.editable && cell.status !== 'paid' ? <button type="button" className="ms-edit" onClick={() => setEditing({ row, col, current: cell.amount_paise })} aria-label={`Change ${col.label} of ${row.unit_label}`}>Edit</button> : null}
                          </>
                        )}
                      </td>
                    );
                  })}
                  {s.show_other ? <td className="ms-cell num">{row.other.amount_paise ? fmt(row.other.amount_paise) : '-'}</td> : null}
                  <td className={`ms-cell num${row.prev_pending_paise > 0 ? ' warn' : ''}`}>{row.prev_pending_paise > 0 ? fmt(row.prev_pending_paise) : '-'}</td>
                  <td className="ms-cell num">{fmt(row.total_paise)}</td>
                  <td className={`ms-cell num strong${row.balance_due_paise > 0 ? ' warn' : ' good'}`}>{row.balance_due_paise > 0 ? fmt(row.balance_due_paise) : 'Nil'}</td>
                  <td className="ms-cell">
                    {row.balance_due_paise > 0 ? (
                      <button type="button" className="btn small ms-all" disabled={busyKey === `${row.tenancy_id}|all`} onClick={() => { setNote(null); pay.mutate({ tenancy_id: row.tenancy_id, month, head_id: 'all' }); }}
                        aria-label={`Mark all paid for ${row.unit_label}, ${fmt(row.balance_due_paise)}`}>{busyKey === `${row.tenancy_id}|all` ? '...' : 'Mark all paid'}</button>
                    ) : <span className="muted">Settled</span>}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" className="ms-sticky">Totals</th>
                {s.columns.map((c) => <td key={c.head_id} className="ms-cell num">{fmt(s.totals.heads[c.head_id].billed_paise)}</td>)}
                {s.show_other ? <td className="ms-cell num">{fmt(s.totals.other_paise)}</td> : null}
                <td className="ms-cell num">{fmt(s.totals.prev_pending_paise)}</td>
                <td className="ms-cell num">{fmt(s.totals.total_paise)}</td>
                <td className="ms-cell num strong">{fmt(s.totals.balance_due_paise)}</td>
                <td />
              </tr>
              <tr className="ms-foot-sub">
                <th scope="row" className="ms-sticky">Collected</th>
                {s.columns.map((c) => <td key={c.head_id} className="ms-cell num good">{fmt(s.totals.heads[c.head_id].collected_paise)}</td>)}
                {s.show_other ? <td /> : null}
                <td colSpan={3} />
                <td />
              </tr>
              <tr className="ms-foot-sub">
                <th scope="row" className="ms-sticky">Pending</th>
                {s.columns.map((c) => <td key={c.head_id} className="ms-cell num warn">{fmt(s.totals.heads[c.head_id].pending_paise)}</td>)}
                {s.show_other ? <td /> : null}
                <td colSpan={3} />
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <p className="muted" style={{ fontSize: 13 }}>Tap Due to record a payment for that column (cash by default, with a receipt). Mark all paid settles the whole bill of the unit, earlier months first.{isOwner ? ' Tap a Paid pill to take it back.' : ''}</p>

      {configure ? <ConfigureColumns propertyId={propertyId} propertyName={propertyName} onClose={() => { setConfigure(false); qc.invalidateQueries({ queryKey: ['rent-sheet'] }); }} /> : null}
      {editing ? (
        <AmountDialog head={editing.col} row={editing.row} current={editing.current} onClose={() => setEditing(null)}
          onSave={async (paise) => { await setSheetEntry({ tenancy_id: editing.row.tenancy_id, month, head_id: editing.col.head_id, amount_paise: paise }); await after(); }} />
      ) : null}
      {undo ? (
        <ConfirmDialog title="Take this payment back?" confirmLabel="Mark unpaid" danger
          onConfirm={async () => { await markSheetUnpaid({ tenancy_id: undo.row.tenancy_id, month, head_id: undo.col.head_id }); await after(); setNote({ tone: 'ok', text: `${undo.col.label} of ${undo.row.unit_label} is unpaid again.` }); }}
          onCancel={() => setUndo(null)}>
          <p>{undo.col.label} of {undo.row.unit_label} ({undo.row.tenant.name}) goes back to due. The receipt stays on record as reversed.</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
