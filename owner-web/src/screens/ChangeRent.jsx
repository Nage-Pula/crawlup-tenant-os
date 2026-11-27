import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { changeRent, getTenancy } from '../api/rent.js';
import { useRefreshMoney } from '../state/useMoney.js';
import { formatPaise, paiseToInput, parseRupees } from '../lib/money.js';
import { addDaysYmd, formatDay, formatMonth, todayIst } from '../lib/ist.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import ErrorState from '../components/ErrorState.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

export default function ChangeRent() {
  const { id } = useParams();
  const navigate = useNavigate();
  const refresh = useRefreshMoney();
  const today = todayIst();
  const query = useQuery({ queryKey: ['tenancy', id], queryFn: () => getTenancy(id) });
  const ty = query.data ? query.data.tenancy : null;
  const [rent, setRent] = useState(null);
  const [from, setFrom] = useState(addDaysYmd(today, 1));
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);

  const mutation = useMutation({
    mutationFn: (body) => changeRent(id, body),
    onSuccess: async (res) => { setDone(res); await refresh(); },
    onError: (err) => setError(err.message),
  });

  const header = <PageHeader title="Change rent" onBack={() => navigate(-1)} />;
  if (query.isPending) return <AppShell nav={false}>{header}<ScreenSkeleton /></AppShell>;
  if (query.isError) return <AppShell nav={false}>{header}<ErrorState error={query.error} onRetry={() => query.refetch()} /></AppShell>;

  const shown = rent !== null ? rent : paiseToInput(ty.rent_paise);
  const parsed = parseRupees(shown, { label: 'new rent' });

  function submit(e) {
    e.preventDefault();
    setError('');
    if (parsed.error) { setError(parsed.error); return; }
    mutation.mutate({ new_rent_paise: parsed.paise, effective_from: from });
  }

  if (done) {
    return (
      <AppShell nav={false}>
        {header}
        <Card title="Rent changed">
          <div className="stack">
            <p>The new rent is {formatPaise(parsed.paise)} a month, from the bill of {formatMonth(done.effective_period)}.</p>
            <p className="muted">{done.applied ? 'It applies to the next bill that is made.' : 'It is scheduled and applies when that month starts.'} Bills already made are not changed.</p>
            <Button onClick={() => navigate(`/tenants/${ty.tenant.public_id}`, { replace: true })}>Back to the tenant</Button>
          </div>
        </Card>
      </AppShell>
    );
  }

  return (
    <AppShell nav={false}>
      {header}
      <form className="t2-form" onSubmit={submit} noValidate>
        <Card>
          <div className="stack">
            <div className="stack" style={{ gap: 2 }}>
              <strong className="wrap-any">{ty.tenant.name}</strong>
              <span className="muted wrap-any" style={{ fontSize: 14 }}>{ty.unit.label}, rent now {formatPaise(ty.rent_paise)} a month</span>
            </div>
            {error ? <div className="inline-error" role="alert">{error}</div> : null}
            <Field label="New rent per month">
              {(p) => (
                <div className="prefixed"><span className="pre" aria-hidden="true">₹</span>
                  <input {...p} className="input" inputMode="decimal" value={shown} autoComplete="off" onChange={(e) => setRent(e.target.value)} /></div>
              )}
            </Field>
            <Field label="From" type="date" value={from} onChange={(e) => setFrom(e.target.value)} hint={from ? `Applies to the first bill starting on or after ${formatDay(from)}. Bills already made stay as they are.` : undefined} />
          </div>
        </Card>
        <Button type="submit" block disabled={mutation.isPending}>{mutation.isPending ? 'Saving' : 'Change the rent'}<Icon name="check" size={20} /></Button>
      </form>
    </AppShell>
  );
}
