import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { downloadStatement, getStatement, sendStatementWhatsapp } from '../api/statement.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { formatPaise } from '../lib/money.js';
import { todayIst, addMonthsYmd } from '../lib/ist.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import WhatsAppIcon from '../components/WhatsAppIcon.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const SEND_TEXT = {
  not_configured: 'WhatsApp is not set up on this server yet, so nothing was sent.',
  no_phone: 'There is no phone number on the owner login to send to.',
  send_failed: 'WhatsApp did not accept the message. Open WhatsApp and send us a hello first if you never have, then try again.',
};

const KPI = [
  { key: 'rent_collected_paise', label: 'Rent collected' },
  { key: 'utility_recovered_paise', label: 'Utility recovered' },
  { key: 'pending_dues_paise', label: 'Pending dues', tone: 'warn' },
  { key: 'expenses', label: 'Utility and building expenses' },
  { key: 'deposits_held_paise', label: 'Security deposits held' },
  { key: 'net_operating_income_paise', label: 'Net operating income', tone: 'strong' },
];

const expensesOf = (r) => r.utility_expenses_paise + r.maintenance_expenses_paise;
const valueOf = (r, key) => (key === 'expenses' ? expensesOf(r) : r[key]);

export default function MonthlyStatement() {
  const { properties } = useSelectedProperty();
  const thisMonth = todayIst().slice(0, 7);
  const [month, setMonth] = useState(addMonthsYmd(`${thisMonth}-01`, -1).slice(0, 7));
  const [propertyId, setPropertyId] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState(null);

  const valid = /^\d{4}-\d{2}$/.test(month) && month <= thisMonth;
  const query = useQuery({
    queryKey: ['statement', month, propertyId],
    queryFn: () => getStatement(month, propertyId || undefined),
    enabled: valid,
    retry: false,
  });

  async function download(format) {
    setBusy(format);
    setMessage(null);
    try {
      await downloadStatement(month, propertyId || undefined, format);
    } catch (err) {
      setMessage({ tone: 'error', text: err.message });
    } finally {
      setBusy('');
    }
  }

  async function send() {
    setBusy('whatsapp');
    setMessage(null);
    try {
      const r = await sendStatementWhatsapp(month, propertyId || undefined);
      setMessage(r.sent ? { tone: 'ok', text: 'The summary is on its way to your WhatsApp.' } : { tone: 'error', text: SEND_TEXT[r.reason] || 'Nothing was sent.' });
    } catch (err) {
      setMessage({ tone: 'error', text: err.message });
    } finally {
      setBusy('');
    }
  }

  const st = query.data;
  return (
    <AppShell>
      <PageHeader eyebrow="Reports" title="Monthly statement" />
      <div className="stack stmt-page">
        <Card title="Monthly Statement & CA Export">
          <div className="stmt-filters">
            <Field label="Month" type="month" max={thisMonth} value={month} onChange={(e) => { setMonth(e.target.value); setMessage(null); }} error={month && !valid ? 'Pick a month that has started.' : ''} />
            <Field label="Property">
              {(p) => (
                <select {...p} className="select" value={propertyId} onChange={(e) => { setPropertyId(e.target.value); setMessage(null); }}>
                  <option value="">All properties</option>
                  {properties.map((x) => <option key={x.public_id} value={x.public_id}>{x.name}</option>)}
                </select>
              )}
            </Field>
          </div>
          <div className="stmt-actions">
            <Button disabled={!valid || Boolean(busy) || !st} onClick={() => download('pdf')}><Icon name="download" size={18} />{busy === 'pdf' ? 'Preparing' : 'Download CA PDF'}</Button>
            <Button variant="ghost" disabled={!valid || Boolean(busy) || !st} onClick={() => download('csv')}><Icon name="download" size={18} />{busy === 'csv' ? 'Preparing' : 'Download CSV'}</Button>
            <Button variant="ghost" disabled={!valid || Boolean(busy) || !st} onClick={send}><WhatsAppIcon size={18} />{busy === 'whatsapp' ? 'Sending' : 'Send on WhatsApp'}</Button>
          </div>
          {message ? <div className={message.tone === 'ok' ? 'inline-note' : 'inline-error'} role={message.tone === 'ok' ? 'status' : 'alert'}>{message.text}</div> : null}
        </Card>

        {!valid ? null : query.isPending ? <ScreenSkeleton /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : (
          <>
            <div className="stmt-kpis" aria-label={`Summary for ${st.month_label}`}>
              {KPI.map((k) => (
                <div key={k.key} className={`kpi${k.tone ? ` ${k.tone}` : ''}`}>
                  <span className="label">{k.label}</span>
                  <span className="num value">{formatPaise(valueOf(st.totals, k.key))}</span>
                </div>
              ))}
            </div>

            <Card title="Building expenses and net property profit">
              <dl className="stmt-dl">
                <div><dt>Total collected</dt><dd className="num">{formatPaise(st.totals.rent_collected_paise + st.totals.utility_recovered_paise)}</dd></div>
                <div><dt>Building expenses</dt><dd className="num">{formatPaise(st.totals.maintenance_expenses_paise)}</dd></div>
                <div className="strong"><dt>Net property profit</dt><dd className="num">{formatPaise(st.totals.net_property_profit_paise)}</dd></div>
              </dl>
              {st.expense_breakdown.length > 0 ? (
                <ul className="stmt-notes">
                  {st.expense_breakdown.map((b) => <li key={b.category} className="muted">{b.category}: {formatPaise(b.amount_paise)}</li>)}
                </ul>
              ) : <p className="muted">No building expenses logged for {st.month_label}. <Link to="/expenses">Add them</Link>.</p>}
              {st.monthly_average.months_counted > 0 ? <p className="muted">Average of the last {st.monthly_average.months_counted} month{st.monthly_average.months_counted === 1 ? '' : 's'}: collected {formatPaise(st.monthly_average.collected_paise)}, expenses {formatPaise(st.monthly_average.expenses_paise)}, net profit {formatPaise(st.monthly_average.net_property_profit_paise)}.</p> : null}
            </Card>

            <Card title={`By property, ${st.month_label}`}>
              {st.properties.length === 0 ? <p className="muted">There is no property yet.</p> : (
                <ul className="stmt-list">
                  {st.properties.map((p) => (
                    <li key={p.property_id} className="stmt-row">
                      <strong className="wrap-any stmt-name">{p.property_name}</strong>
                      <dl className="stmt-dl">
                        <div><dt>Rent collected</dt><dd className="num">{formatPaise(p.rent_collected_paise)}</dd></div>
                        <div><dt>Utility recovered</dt><dd className="num">{formatPaise(p.utility_recovered_paise)}</dd></div>
                        <div><dt>Pending dues</dt><dd className="num">{formatPaise(p.pending_dues_paise)}</dd></div>
                        <div><dt>Expenses</dt><dd className="num">{formatPaise(expensesOf(p))}</dd></div>
                        <div><dt>Deposits held</dt><dd className="num">{formatPaise(p.deposits_held_paise)}</dd></div>
                        <div className="strong"><dt>Net operating income</dt><dd className="num">{formatPaise(p.net_operating_income_paise)}</dd></div>
                      </dl>
                    </li>
                  ))}
                </ul>
              )}
              <ul className="stmt-notes">
                {st.notes.map((n) => <li key={n} className="muted">{n}</li>)}
              </ul>
            </Card>
          </>
        )}
        <p className="muted"><Link to="/reports">Back to Reports</Link></p>
      </div>
    </AppShell>
  );
}
