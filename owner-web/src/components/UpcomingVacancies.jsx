import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { updateVacancy } from '../api/vacancies.js';
import { useUpcomingVacancies } from '../state/useUpcomingVacancies.js';
import { formatPaise } from '../lib/money.js';
import { formatDay } from '../lib/ist.js';
import { availabilityMessage, daysText, urgency, whatsappShareUrl } from '../lib/vacancy.js';
import Card from './Card.jsx';
import WhatsAppIcon from './WhatsAppIcon.jsx';

const STATUS_TEXT = { open: 'Tenant told us', acknowledged: 'Seen', confirmed: 'Confirmed', relisted: 'Relisted' };
const WINDOWS = [{ days: 7, label: '7 days' }, { days: 15, label: '15 days' }, { days: 30, label: '30 days' }];

// Dashboard widget: beds and flats that are about to be free, how much rent leaves with them, and one tap to tell people on WhatsApp.
export default function UpcomingVacancies() {
  const { query } = useUpcomingVacancies();
  const queryClient = useQueryClient();
  const [windowDays, setWindowDays] = useState(30);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  if (query.isPending || query.isError) return null;
  const all = Array.isArray(query.data && query.data.vacancies) ? query.data.vacancies : [];
  const summary = (query.data && query.data.summary) || {};
  const shown = all.filter((v) => v.days_remaining <= windowDays);
  const atRisk = shown.reduce((s, v) => s + v.monthly_rent_at_risk_paise, 0);
  const sharable = shown.filter((v) => v.status !== 'relisted');

  async function act(v, action) {
    setBusy(v.public_id);
    setError('');
    try {
      await updateVacancy(v.public_id, { action });
      await queryClient.invalidateQueries({ queryKey: ['vacancies'] });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <Card title="Upcoming vacancies" className="vac-card" action={<span className="aside">next {windowDays} days</span>}>
      <div className="vac-tabs" role="group" aria-label="Vacancy window">
        {WINDOWS.map((w) => {
          const s = summary[`within_${w.days}`];
          return (
            <button key={w.days} type="button" className={`vac-tab${windowDays === w.days ? ' active' : ''}`} aria-pressed={windowDays === w.days} onClick={() => setWindowDays(w.days)}>
              <span className="num vac-tab-n">{s.count}</span>
              <span className="vac-tab-l">within {w.label}</span>
            </button>
          );
        })}
      </div>

      {shown.length === 0 ? (
        <p className="muted vac-empty">No one is leaving in the next {windowDays} days.</p>
      ) : (
        <>
          <p className="vac-risk">
            <span className="muted">Rent at risk</span> <strong className="num">{formatPaise(atRisk)}</strong> <span className="muted">a month</span>
          </p>
          {error ? <div className="inline-error" role="alert">{error}</div> : null}
          <ul className="vac-list" aria-label="Beds and flats vacating soon">
            {shown.map((v) => (
              <li key={v.public_id} className={`vac-row ${urgency(v.days_remaining)}`}>
                <div className="vac-main">
                  <strong className="wrap-any">{v.unit.label}</strong>
                  <span className="muted wrap-any">{v.property.name}</span>
                  <span className="muted wrap-any">{v.tenant_name}</span>
                </div>
                <div className="vac-side">
                  <span className={`vac-when ${urgency(v.days_remaining)}`}>{daysText(v.days_remaining)}</span>
                  <span className="muted num">{formatDay(v.expected_vacate_date)}</span>
                  <span className="num vac-rent">{formatPaise(v.monthly_rent_at_risk_paise)}</span>
                </div>
                <div className="vac-foot">
                  <span className={`vac-status ${v.status}`}>{STATUS_TEXT[v.status] || v.status}</span>
                  <span className="vac-actions">
                    {v.status === 'open' || v.status === 'acknowledged' ? <button type="button" className="vac-link" disabled={busy === v.public_id} onClick={() => act(v, 'confirm')}>Confirm</button> : null}
                    {v.status !== 'relisted' ? <button type="button" className="vac-link" disabled={busy === v.public_id} onClick={() => act(v, 'mark_relisted')}>Mark relisted</button> : null}
                    <button type="button" className="vac-link danger" disabled={busy === v.public_id} onClick={() => act(v, 'cancel')}>Cancel notice</button>
                  </span>
                </div>
              </li>
            ))}
          </ul>
          {sharable.length > 0 ? (
            <a className="btn block vac-share" href={whatsappShareUrl(availabilityMessage(sharable))} target="_blank" rel="noopener noreferrer">
              <WhatsAppIcon size={18} />
              Share availability on WhatsApp
            </a>
          ) : null}
        </>
      )}
    </Card>
  );
}
