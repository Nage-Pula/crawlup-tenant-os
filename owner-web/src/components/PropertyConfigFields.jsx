import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getAccount, updateAccount } from '../api/account.js';
import { useAuth } from '../state/AuthContext.jsx';
import { DEFAULT_GST_BPS, GST_RATES, UNIT_LABEL_SUGGESTIONS, VPA_MAX, VPA_PATTERN, gstLabel } from '../lib/propertyConfig.js';
import { termsForProperty } from '../lib/terms.js';
import Button from './Button.jsx';
import Field from './Field.jsx';
import Switch from './Switch.jsx';

function ChipChoices({ label, children }) {
  return (
    <div className="stack" style={{ gap: 8 }}>
      <span className="label cfg-label">{label}</span>
      <div className="chip-wrap">{children}</div>
    </div>
  );
}

function ChoiceChip({ active, disabled, onClick, children }) {
  return (
    <button type="button" className="chip" aria-pressed={active ? 'true' : 'false'} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

// The account level UPI: shown so the owner knows where rent goes by default, and can add one when there is none.
function AccountUpi({ canEdit }) {
  const queryClient = useQueryClient();
  const accountQuery = useQuery({ queryKey: ['account'], queryFn: getAccount, enabled: canEdit });
  const [vpa, setVpa] = useState('');
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: (value) => updateAccount({ default_upi_vpa: value }),
    onSuccess: () => {
      setVpa('');
      return queryClient.invalidateQueries({ queryKey: ['account'] });
    },
    onError: (err) => setError(err.message),
  });

  if (!canEdit) return <p className="muted">The account UPI is managed by the owner.</p>;
  if (accountQuery.isPending) return <p className="muted">Checking your account UPI.</p>;
  if (accountQuery.isError) return <p className="muted">Could not load your account UPI. You can still set one for this property below.</p>;

  const current = accountQuery.data?.account?.default_upi_vpa;
  if (current) return <p>Rent goes to your account UPI <strong className="wrap-any">{current}</strong> unless you set a different one below.</p>;

  function save() {
    const value = vpa.trim();
    if (!value || value.length > VPA_MAX || !VPA_PATTERN.test(value)) {
      setError('Use the form name@bank, up to 100 characters.');
      return;
    }
    setError('');
    mutation.mutate(value);
  }

  return (
    <div className="stack" style={{ gap: 10 }}>
      <p className="inline-note" role="note">You have no account UPI yet. Add one so tenants know where to pay rent.</p>
      <Field label="Your account UPI" error={error} value={vpa} onChange={(e) => setVpa(e.target.value)} autoComplete="off" placeholder="name@bank" />
      <Button variant="ghost" disabled={mutation.isPending} onClick={save}>{mutation.isPending ? 'Saving' : 'Save as my account UPI'}</Button>
    </div>
  );
}

// The settings of a property, used by the Add property wizard (step 3) and by Property settings.
// values and errors use the field names of lib/propertyConfig.js. readOnly shows the same form without any way to change it.
export default function PropertyConfigFields({ type, values, setValue, errors = {}, readOnly = false }) {
  const { user } = useAuth();
  const owner = user && user.role === 'owner';
  const many = termsForProperty({ type }).many;
  const suggestions = UNIT_LABEL_SUGGESTIONS[type] || [];

  return (
    <div className="cfg">
      <section className="cfg-section" aria-labelledby="cfg-gst">
        <h3 id="cfg-gst" className="cfg-title">GST on rent</h3>
        <Switch
          label="Charge GST on rent"
          hint={`Adds GST on top of the rent in new bills for every ${many} of this property. A single unit can still decide for itself.`}
          checked={values.gstOn}
          disabled={readOnly}
          onChange={(on) => {
            setValue('gstOn', on);
            if (on && !GST_RATES.includes(values.gstRate)) setValue('gstRate', DEFAULT_GST_BPS);
          }}
        />
        {values.gstOn ? (
          <>
            <ChipChoices label="GST rate">
              {GST_RATES.map((r) => (
                <ChoiceChip key={r} active={values.gstRate === r} disabled={readOnly} onClick={() => setValue('gstRate', r)}>{gstLabel(r)}</ChoiceChip>
              ))}
            </ChipChoices>
            {errors.gstRate ? <span className="field-error" role="alert">{errors.gstRate}</span> : null}
          </>
        ) : null}
      </section>

      <section className="cfg-section" aria-labelledby="cfg-esc">
        <h3 id="cfg-esc" className="cfg-title">Yearly rent increase</h3>
        <Switch
          label="Raise the rent every year"
          hint="Raises the rent by the percent below on each cycle, for new tenancies only. You can change it for each tenancy."
          checked={values.escOn}
          disabled={readOnly}
          onChange={(on) => setValue('escOn', on)}
        />
        {values.escOn ? (
          <div className="cfg-pair">
            <Field label="Increase in percent" error={errors.escPct} value={values.escPct} onChange={(e) => setValue('escPct', e.target.value)} inputMode="decimal" autoComplete="off" disabled={readOnly} />
            <Field label="Every how many months" error={errors.escCycle} value={values.escCycle} onChange={(e) => setValue('escCycle', e.target.value.replace(/\D/g, ''))} inputMode="numeric" autoComplete="off" disabled={readOnly} />
          </div>
        ) : null}
      </section>

      <section className="cfg-section" aria-labelledby="cfg-label">
        <h3 id="cfg-label" className="cfg-title">What do you call a unit?</h3>
        <p className="muted">Only changes the words shown in the app. Leave it empty to use the usual words.</p>
        {suggestions.length > 0 ? (
          <ChipChoices label="Suggestions">
            {suggestions.map((s) => (
              <ChoiceChip key={s} active={values.label === s} disabled={readOnly} onClick={() => setValue('label', values.label === s ? '' : s)}>{s}</ChoiceChip>
            ))}
          </ChipChoices>
        ) : null}
        <div className="cfg-pair">
          <Field label="Name of one unit" error={errors.label} value={values.label} onChange={(e) => setValue('label', e.target.value)} maxLength={30} autoComplete="off" placeholder="Shop" disabled={readOnly} />
          <Field label="Plural (optional)" error={errors.labelPlural} value={values.labelPlural} onChange={(e) => setValue('labelPlural', e.target.value)} maxLength={40} autoComplete="off" placeholder="Shops" disabled={readOnly} />
        </div>
      </section>

      <section className="cfg-section" aria-labelledby="cfg-upi">
        <h3 id="cfg-upi" className="cfg-title">UPI for rent</h3>
        <AccountUpi canEdit={owner} />
        <Switch
          label="Use a different UPI for this property"
          hint="Rent of this property is paid to this UPI instead of your account UPI, from new bills on."
          checked={values.upiOverride}
          disabled={readOnly}
          onChange={(on) => setValue('upiOverride', on)}
        />
        {values.upiOverride ? (
          <Field label="UPI for this property" error={errors.upiVpa} value={values.upiVpa} onChange={(e) => setValue('upiVpa', e.target.value)} autoComplete="off" placeholder="name@bank" disabled={readOnly} />
        ) : null}
      </section>

      <section className="cfg-section" aria-labelledby="cfg-prorate">
        <h3 id="cfg-prorate" className="cfg-title">Part months</h3>
        <Switch
          label="Charge rent by the day for part months"
          hint="A tenant who moves in mid month pays only for the days they stay, in new bills."
          checked={values.proration}
          disabled={readOnly}
          onChange={(on) => setValue('proration', on)}
        />
      </section>

    </div>
  );
}
