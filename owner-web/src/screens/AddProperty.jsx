import { trackFeature } from '../lib/pxTracker.js';
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createProperty } from '../api/properties.js';
import { useAuth } from '../state/AuthContext.jsx';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { WIZARD_TYPES, defaultsFor, fieldErrorFromApi, toApiConfig, validateConfig } from '../lib/propertyConfig.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import Field from '../components/Field.jsx';
import Icon from '../components/Icon.jsx';
import PropertyConfigFields from '../components/PropertyConfigFields.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

const TOTAL_STEPS = 3;

function Progress({ step }) {
  return (
    <div className="wiz-progress" role="progressbar" aria-valuemin={1} aria-valuemax={TOTAL_STEPS} aria-valuenow={step} aria-label={`Step ${step} of ${TOTAL_STEPS}`}>
      {Array.from({ length: TOTAL_STEPS }, (_, i) => (
        <span key={i} className={i < step ? 'on' : ''} />
      ))}
    </div>
  );
}

// First login or later: pick the type, give the details, set up the defaults. Nothing is saved until the last step.
export default function AddProperty() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { propertiesQuery, properties, select } = useSelectedProperty();

  const [step, setStep] = useState(1);
  const [type, setType] = useState(null);
  const [name, setName] = useState('');
  const [city, setCity] = useState('');
  const [pincode, setPincode] = useState('');
  const [address, setAddress] = useState('');
  const [config, setConfig] = useState(() => defaultsFor());
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');

  const mutation = useMutation({ mutationFn: createProperty });

  // Only the owner adds a property. Staff who open the address land on Home.
  if (user && user.role !== 'owner') return <Navigate to="/home" replace />;

  const header = (
    <PageHeader
      eyebrow={`Step ${step} of ${TOTAL_STEPS}`}
      title="Add property"
      tools={false}
      phoneSwitcher={false}
      onBack={step > 1 ? () => { setErrors({}); setFormError(''); setStep(step - 1); } : undefined}
    />
  );

  if (propertiesQuery.isPending) {
    return (
      <AppShell nav={false} side={false}>
        {header}
        <ScreenSkeleton />
      </AppShell>
    );
  }

  // No properties yet: this is the first login. There is nothing to go back to and Skip is not offered.
  const firstRun = properties.length === 0 && !propertiesQuery.isError;
  const back = (window.history.state && window.history.state.idx > 0) ? -1 : '/home';

  function chooseType(t) {
    setType(t);
    setConfig(defaultsFor());
    setErrors({});
  }

  function setConfigValue(key, value) {
    setConfig((c) => ({ ...c, [key]: value }));
  }

  function validateStep(n) {
    const next = {};
    if (n === 1 && !type) next.type = 'Pick the kind of property.';
    if (n === 2) {
      if (!name.trim()) next.name = 'Enter the property name.';
      else if (name.trim().length > 191) next.name = 'Use at most 191 characters.';
      if (!city.trim()) next.city = 'Enter the city.';
      if (!/^\d{6}$/.test(pincode.trim())) next.pincode = 'Enter the 6 digit pincode.';
      if (address.trim().length > 255) next.address = 'Use at most 255 characters.';
    }
    if (n === 3) Object.assign(next, validateConfig(config));
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  function next() {
    setFormError('');
    if (!validateStep(step)) return;
    setStep(step + 1);
  }

  function submit(e) {
    e.preventDefault();
    if (step < TOTAL_STEPS) {
      next();
      return;
    }
    finish(false);
  }

  // skipConfig: "Set up later in Settings" creates the property with the defaults of its type and no custom settings.
  function finish(skipConfig) {
    setFormError('');
    if (!skipConfig && !validateStep(3)) return;
    mutation.mutate(
      {
        name: name.trim(),
        type,
        city: city.trim(),
        pincode: pincode.trim(),
        ...(address.trim() ? { address_line: address.trim() } : {}),
        ...(skipConfig ? {} : { config: toApiConfig(config) }),
      },
      {
        onSuccess: async (data) => {
          trackFeature('property_created', { property_type: type });
          await queryClient.invalidateQueries({ queryKey: ['properties'] });
          select(data.property.public_id);
          navigate('/rooms', { replace: true, state: { justCreated: true } });
        },
        onError: (err) => {
          const hit = fieldErrorFromApi(err.message);
          if (hit) {
            setErrors({ [hit.field]: hit.message });
            setStep(hit.step);
          }
          setFormError(err.message);
        },
      },
    );
  }

  const last = step === TOTAL_STEPS;

  return (
    <AppShell nav={false} side={false}>
      {header}
      <div className="wizard">
        <Progress step={step} />
        <form className="stack wiz-form" onSubmit={submit} noValidate>
          {formError ? <div className="inline-error" role="alert">{formError}</div> : null}

          {step === 1 ? (
            <section className="stack" aria-labelledby="wiz-type">
              <h2 id="wiz-type" className="wiz-title">What kind of property is it?</h2>
              <p className="muted">This decides which rooms, flats or shops you can add.</p>
              <div className="type-grid" role="radiogroup" aria-labelledby="wiz-type">
                {WIZARD_TYPES.map((t) => (
                  <button
                    key={t.type}
                    type="button"
                    role="radio"
                    aria-checked={type === t.type}
                    className="type-card"
                    onClick={() => chooseType(t.type)}
                  >
                    <span className="tc-ico" aria-hidden="true"><Icon name={t.icon} size={24} /></span>
                    <span className="tc-title">{t.title}</span>
                    <span className="tc-text">{t.text}</span>
                  </button>
                ))}
              </div>
              {errors.type ? <span className="field-error" role="alert">{errors.type}</span> : null}
            </section>
          ) : null}

          {step === 2 ? (
            <Card title="Property details">
              <div className="stack" style={{ gap: 16 }}>
                <Field label="Property name" error={errors.name} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" placeholder="Sri Lakshmi Residency" />
                <Field label="City" error={errors.city} value={city} onChange={(e) => setCity(e.target.value)} autoComplete="address-level2" placeholder="Hyderabad" />
                <Field label="Pincode" error={errors.pincode} value={pincode} onChange={(e) => setPincode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="postal-code" placeholder="500072" />
                <Field label="Address (optional)" error={errors.address} value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="street-address" />
              </div>
            </Card>
          ) : null}

          {step === 3 ? (
            <section className="stack" aria-labelledby="wiz-config">
              <h2 id="wiz-config" className="wiz-title">Set up the basics</h2>
              <p className="muted">Every setting starts off, except charging rent by the day for part months. Turn on only what you need. You can change all of it later in Property settings, and a change applies to new bills only.</p>
              <Card>
                <PropertyConfigFields type={type} values={config} setValue={setConfigValue} errors={errors} />
              </Card>
            </section>
          ) : null}

          <div className="wiz-actions">
            {last ? (
              <Button type="submit" block disabled={mutation.isPending}>
                {mutation.isPending ? 'Creating' : 'Create property'}
                {mutation.isPending ? null : <Icon name="check" size={20} />}
              </Button>
            ) : (
              <Button type="submit" block>
                Continue
                <Icon name="arrowRight" size={20} />
              </Button>
            )}
            {last ? (
              <button type="button" className="link-btn wiz-skip" onClick={() => finish(true)} disabled={mutation.isPending}>
                Set up later in Settings
              </button>
            ) : null}
            {!firstRun ? (
              <Button variant="ghost" block onClick={() => navigate(back)}>Cancel</Button>
            ) : null}
          </div>
        </form>
      </div>
    </AppShell>
  );
}
