import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createExpense, createExpenseCategory, createRecurringBill, deleteExpense, getExpenseSummary, listExpenseCategories, listExpenses, listRecurringBills, updateExpense, updateRecurringBill,
} from '../api/ledgerSheet.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { formatPaise, paiseToInput, parseRupees } from '../lib/money.js';
import { addMonthsYmd, formatDay, formatMonthLong, todayIst } from '../lib/ist.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import EmptyState from '../components/EmptyState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ConfirmDialog, Dialog } from '../components/Dialog.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const thisMonth = () => todayIst().slice(0, 7);

function ExpenseDialog({ expense, properties, defaultProperty, categories, bills, month, onClose, onDone }) {
  const editing = Boolean(expense);
  const [propertyId, setPropertyId] = useState(expense ? expense.property.public_id : (defaultProperty && defaultProperty !== 'all' ? defaultProperty : (properties[0] ? properties[0].public_id : '')));
  const [billId, setBillId] = useState('');
  const [categoryId, setCategoryId] = useState(expense ? expense.category.public_id : '');
  const [amount, setAmount] = useState(expense ? paiseToInput(expense.amount_paise) : '');
  const [m, setM] = useState(expense ? expense.month : month);
  const [vendor, setVendor] = useState(expense ? expense.vendor || '' : '');
  const [note, setNote] = useState(expense ? expense.note || '' : '');
  const [error, setError] = useState('');
  const myBills = bills.filter((b) => b.is_active && b.property.public_id === propertyId);
  const cats = categories.filter((c) => c.is_active || c.public_id === categoryId);
  const save = useMutation({
    mutationFn: (body) => (editing ? updateExpense(expense.public_id, body) : createExpense(body)),
    onSuccess: async () => { await onDone(); onClose(); },
    onError: (e) => setError(e.message),
  });
  function pickBill(id) {
    setBillId(id);
    const b = bills.find((x) => x.public_id === id);
    if (b) {
      setCategoryId(b.category.public_id);
      if (b.default_amount_paise) setAmount(paiseToInput(b.default_amount_paise));
      if (b.supplier) setVendor(b.supplier);
    }
  }
  function submit(e) {
    e.preventDefault();
    setError('');
    if (!categoryId) { setError('Pick a category.'); return; }
    const r = parseRupees(amount, { label: 'amount' });
    if (r.error) { setError(r.error); return; }
    const body = { category_id: categoryId, month: m, amount_paise: r.paise, vendor: vendor.trim() || null, note: note.trim() || null };
    if (!editing) { body.property_id = propertyId; if (billId) body.recurring_bill_id = billId; }
    save.mutate(body);
  }
  return (
    <Dialog title={editing ? 'Change expense' : 'Add building expense'} onClose={onClose} busy={save.isPending}>
      <form className="stack dlg-body" onSubmit={submit} noValidate>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        {editing ? null : (
          <Field label="Property">{(p) => <select {...p} className="select" value={propertyId} onChange={(e) => { setPropertyId(e.target.value); setBillId(''); }}>{properties.map((x) => <option key={x.public_id} value={x.public_id}>{x.name}</option>)}</select>}</Field>
        )}
        {!editing && myBills.length > 0 ? (
          <Field label="Saved bill (optional)" hint="Fills the category, amount and supplier for you.">{(p) => <select {...p} className="select" value={billId} onChange={(e) => pickBill(e.target.value)}><option value="">Not from a saved bill</option>{myBills.map((b) => <option key={b.public_id} value={b.public_id}>{b.label}</option>)}</select>}</Field>
        ) : null}
        <Field label="Category">{(p) => <select {...p} className="select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}><option value="">Choose</option>{cats.map((c) => <option key={c.public_id} value={c.public_id}>{c.name}</option>)}</select>}</Field>
        <Field label="Amount (Rs)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoComplete="off" />
        <Field label="For the month" type="month" value={m} onChange={(e) => setM(e.target.value)} />
        <Field label="Paid to (optional)" value={vendor} maxLength={80} onChange={(e) => setVendor(e.target.value)} autoComplete="off" />
        <Field label="Note (optional)" value={note} maxLength={255} onChange={(e) => setNote(e.target.value)} autoComplete="off" />
        <Button type="submit" block disabled={save.isPending}>{save.isPending ? 'Saving' : editing ? 'Save changes' : 'Add expense'}</Button>
      </form>
    </Dialog>
  );
}

function BillDialog({ properties, defaultProperty, categories, onClose, onDone }) {
  const [propertyId, setPropertyId] = useState(defaultProperty && defaultProperty !== 'all' ? defaultProperty : (properties[0] ? properties[0].public_id : ''));
  const [categoryId, setCategoryId] = useState('');
  const [label, setLabel] = useState('');
  const [ref, setRef] = useState('');
  const [floor, setFloor] = useState('');
  const [supplier, setSupplier] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const save = useMutation({ mutationFn: createRecurringBill, onSuccess: async () => { await onDone(); onClose(); }, onError: (e) => setError(e.message) });
  function submit(e) {
    e.preventDefault();
    setError('');
    if (!categoryId) { setError('Pick a category.'); return; }
    if (!label.trim()) { setError('Give the bill a name.'); return; }
    const body = { property_id: propertyId, category_id: categoryId, label: label.trim(), account_ref: ref.trim() || null, floor_label: floor.trim() || null, supplier: supplier.trim() || null };
    if (amount.trim() !== '') {
      const r = parseRupees(amount, { label: 'usual amount' });
      if (r.error) { setError(r.error); return; }
      body.default_amount_paise = r.paise;
    }
    save.mutate(body);
  }
  return (
    <Dialog title="Save a recurring bill or meter" onClose={onClose} busy={save.isPending}>
      <form className="stack dlg-body" onSubmit={submit} noValidate>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Field label="Property">{(p) => <select {...p} className="select" value={propertyId} onChange={(e) => setPropertyId(e.target.value)}>{properties.map((x) => <option key={x.public_id} value={x.public_id}>{x.name}</option>)}</select>}</Field>
        <Field label="Category">{(p) => <select {...p} className="select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}><option value="">Choose</option>{categories.filter((c) => c.is_active).map((c) => <option key={c.public_id} value={c.public_id}>{c.name}</option>)}</select>}</Field>
        <Field label="Name" placeholder="for example Electricity meter, 2nd floor" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} autoComplete="off" />
        <Field label="Meter or account number (USC, SC, consumer no.)" value={ref} maxLength={60} onChange={(e) => setRef(e.target.value)} autoComplete="off" />
        <Field label="Floor (optional)" value={floor} maxLength={40} onChange={(e) => setFloor(e.target.value)} autoComplete="off" />
        <Field label="Supplier (optional)" value={supplier} maxLength={80} onChange={(e) => setSupplier(e.target.value)} autoComplete="off" />
        <Field label="Usual amount (Rs, optional)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoComplete="off" />
        <Button type="submit" block disabled={save.isPending}>{save.isPending ? 'Saving' : 'Save bill'}</Button>
      </form>
    </Dialog>
  );
}

export default function Expenses() {
  const qc = useQueryClient();
  const { propertiesQuery, scope, isAll, selected, properties } = useSelectedProperty();
  const [month, setMonth] = useState(thisMonth());
  const [dialog, setDialog] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [newCategory, setNewCategory] = useState('');
  const [catError, setCatError] = useState('');

  const summary = useQuery({ queryKey: ['expenses-summary', scope, month], queryFn: () => getExpenseSummary(scope, month, 6), enabled: Boolean(scope), retry: false });
  const list = useQuery({ queryKey: ['expenses-list', scope, month], queryFn: () => listExpenses(scope, month), enabled: Boolean(scope), retry: false });
  const cats = useQuery({ queryKey: ['expense-categories'], queryFn: listExpenseCategories });
  const bills = useQuery({ queryKey: ['recurring-bills', scope], queryFn: () => listRecurringBills(scope), enabled: Boolean(scope), retry: false });
  const refresh = () => Promise.all(['expenses-summary', 'expenses-list', 'expense-categories', 'recurring-bills', 'statement'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const addCategory = useMutation({ mutationFn: createExpenseCategory, onSuccess: async () => { setNewCategory(''); setCatError(''); await refresh(); }, onError: (e) => setCatError(e.message) });
  const toggleBill = useMutation({ mutationFn: ({ id, on }) => updateRecurringBill(id, { is_active: on }), onSuccess: refresh });
  const remove = async () => { await deleteExpense(removing.public_id); await refresh(); };

  const header = <PageHeader eyebrow={isAll ? 'All properties' : selected ? selected.name : ''} title="Expenses and profit" actions={<Button onClick={() => setDialog({ kind: 'expense' })}><Icon name="plus" size={18} />Add expense</Button>} />;
  if (propertiesQuery.isPending || !scope || summary.isPending) return <AppShell>{header}<ScreenSkeleton /></AppShell>;
  if (summary.isError) return <AppShell>{header}<ErrorState error={summary.error} onRetry={() => summary.refetch()} /></AppShell>;
  const s = summary.data;
  const canNext = month < thisMonth();
  const categories = cats.data ? cats.data.categories : [];
  const billRows = bills.data ? bills.data.recurring_bills : [];
  const expenses = list.data ? list.data.expenses : [];
  const maxCat = Math.max(1, ...s.by_category.map((c) => c.amount_paise));
  const profitTone = s.net_property_profit_paise < 0 ? 'bad' : 'good';

  return (
    <AppShell>
      {header}
      <div className="stack ex-page">
        <div className="ms-month" role="group" aria-label="Month">
          <button type="button" className="icon-btn" aria-label="Previous month" onClick={() => setMonth(addMonthsYmd(`${month}-01`, -1).slice(0, 7))}><Icon name="chevronLeft" size={18} /></button>
          <strong>{formatMonthLong(`${month}-01`)}</strong>
          <button type="button" className="icon-btn" aria-label="Next month" disabled={!canNext} onClick={() => setMonth(addMonthsYmd(`${month}-01`, 1).slice(0, 7))}><Icon name="chevronRight" size={18} /></button>
        </div>

        <div className="ex-equation" aria-label="Total collected minus building expenses equals net property profit">
          <div className="ex-card"><span className="label">Total collected</span><span className="num value">{formatPaise(s.total_collected_paise)}</span></div>
          <span className="ex-op" aria-hidden="true">{'−'}</span>
          <div className="ex-card"><span className="label">Building expenses</span><span className="num value">{formatPaise(s.building_expenses_paise)}</span></div>
          <span className="ex-op" aria-hidden="true">=</span>
          <div className={`ex-card profit ${profitTone}`}><span className="label">Net property profit</span><span className="num value">{formatPaise(s.net_property_profit_paise)}</span></div>
        </div>
        <p className="muted" style={{ fontSize: 13 }}>Collected is rent received in the month, after refunds. <Link to="/reports/statement">The CA statement</Link> carries these same figures.</p>

        <Card title="Where it went">
          {s.by_category.length === 0 ? <p className="muted">No expenses logged for this month.</p> : (
            <ul className="ex-cats">
              {s.by_category.map((c) => (
                <li key={c.category}>
                  <span className="ex-cat-name">{c.category}</span>
                  <span className="ex-cat-bar" aria-hidden="true"><span style={{ width: `${Math.round((c.amount_paise / maxCat) * 100)}%` }} /></span>
                  <span className="num">{formatPaise(c.amount_paise)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Last 6 months">
          <div className="ex-trend" role="table" aria-label="Collected, expenses and profit by month">
            <div className="ex-trend-row head" role="row"><span role="columnheader">Month</span><span role="columnheader">Collected</span><span role="columnheader">Expenses</span><span role="columnheader">Profit</span></div>
            {s.trend.map((m) => (
              <div className="ex-trend-row" role="row" key={m.month}>
                <span role="cell">{formatMonthLong(`${m.month}-01`)}</span>
                <span role="cell" className="num">{formatPaise(m.collected_paise)}</span>
                <span role="cell" className="num">{formatPaise(m.expenses_paise)}</span>
                <span role="cell" className={`num ${m.net_profit_paise < 0 ? 'bad' : ''}`}>{formatPaise(m.net_profit_paise)}</span>
              </div>
            ))}
            <div className="ex-trend-row foot" role="row">
              <span role="cell">Monthly average{s.monthly_average.months_counted ? ` (${s.monthly_average.months_counted} mo)` : ''}</span>
              <span role="cell" className="num">{formatPaise(s.monthly_average.collected_paise)}</span>
              <span role="cell" className="num">{formatPaise(s.monthly_average.expenses_paise)}</span>
              <span role="cell" className="num">{formatPaise(s.monthly_average.net_profit_paise)}</span>
            </div>
          </div>
        </Card>

        <Card title={`Expenses, ${formatMonthLong(`${month}-01`)}`}>
          {list.isPending ? <ScreenSkeleton /> : expenses.length === 0 ? (
            <EmptyState icon="wallet" title="Nothing logged" text="Add the month's electricity, water, WiFi, salary and other building bills." action={<Button onClick={() => setDialog({ kind: 'expense' })}>Add expense</Button>} />
          ) : (
            <ul className="ex-list">
              {expenses.map((e) => (
                <li key={e.public_id} className="ex-row">
                  <div className="stack" style={{ gap: 0, minWidth: 0 }}>
                    <strong className="wrap-any">{e.category.name}{e.recurring_bill ? `, ${e.recurring_bill.label}` : ''}</strong>
                    <span className="muted wrap-any" style={{ fontSize: 13 }}>{formatDay(e.expense_date)}{isAll ? `, ${e.property.name}` : ''}{e.vendor ? `, ${e.vendor}` : ''}{e.note ? `, ${e.note}` : ''}</span>
                  </div>
                  <span className="num">{formatPaise(e.amount_paise)}</span>
                  <span className="ex-actions">
                    <button type="button" className="icon-btn" aria-label={`Change the ${e.category.name} expense`} onClick={() => setDialog({ kind: 'expense', expense: e })}><Icon name="edit" size={18} /></button>
                    <button type="button" className="icon-btn" aria-label={`Delete the ${e.category.name} expense`} onClick={() => setRemoving(e)}><Icon name="trash" size={18} /></button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Saved bills and meters">
          <p className="muted" style={{ fontSize: 14 }}>Save a meter or account once (for example Electricity USC number of the 2nd floor), then log its monthly bill in two taps.</p>
          {billRows.length === 0 ? <p className="muted">Nothing saved yet.</p> : (
            <ul className="ex-list">
              {billRows.map((b) => (
                <li key={b.public_id} className={`ex-row${b.is_active ? '' : ' off'}`}>
                  <div className="stack" style={{ gap: 0, minWidth: 0 }}>
                    <strong className="wrap-any">{b.label}</strong>
                    <span className="muted wrap-any" style={{ fontSize: 13 }}>{b.category.name}{isAll ? `, ${b.property.name}` : ''}{b.account_ref ? `, ${b.account_ref}` : ''}{b.floor_label ? `, ${b.floor_label}` : ''}{b.supplier ? `, ${b.supplier}` : ''}</span>
                  </div>
                  <span className="num">{b.default_amount_paise ? formatPaise(b.default_amount_paise) : ''}</span>
                  <Button variant="ghost" disabled={toggleBill.isPending} onClick={() => toggleBill.mutate({ id: b.public_id, on: !b.is_active })}>{b.is_active ? 'Remove' : 'Bring back'}</Button>
                </li>
              ))}
            </ul>
          )}
          <Button variant="ghost" onClick={() => setDialog({ kind: 'bill' })}><Icon name="plus" size={18} />Save a bill or meter</Button>
        </Card>

        <Card title="Categories">
          <p className="muted" style={{ fontSize: 14 }}>{categories.filter((c) => c.is_active).map((c) => c.name).join(', ')}</p>
          <form className="row ex-cat-add" onSubmit={(e) => { e.preventDefault(); if (newCategory.trim()) addCategory.mutate(newCategory.trim()); }}>
            <input className="input" aria-label="New category name" placeholder="New category, for example Lift service" value={newCategory} maxLength={60} onChange={(e) => setNewCategory(e.target.value)} />
            <Button type="submit" variant="ghost" disabled={addCategory.isPending}>Add</Button>
          </form>
          {catError ? <p className="field-error" role="alert">{catError}</p> : null}
        </Card>
      </div>

      {dialog && dialog.kind === 'expense' ? <ExpenseDialog expense={dialog.expense} properties={properties} defaultProperty={scope} categories={categories} bills={billRows} month={month} onClose={() => setDialog(null)} onDone={refresh} /> : null}
      {dialog && dialog.kind === 'bill' ? <BillDialog properties={properties} defaultProperty={scope} categories={categories} onClose={() => setDialog(null)} onDone={refresh} /> : null}
      {removing ? (
        <ConfirmDialog title="Delete this expense?" confirmLabel="Delete" danger onConfirm={remove} onCancel={() => setRemoving(null)}>
          <p>{removing.category.name} of {formatPaise(removing.amount_paise)} for {formatMonthLong(`${removing.month}-01`)} is removed and the profit goes up by that much.</p>
        </ConfirmDialog>
      ) : null}
    </AppShell>
  );
}
