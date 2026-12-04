import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getConfig, updateConfig } from '../api/properties.js';
import { useAuth } from '../state/AuthContext.jsx';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { fieldErrorFromApi, fromApiConfig, toApiConfig, validateConfig } from '../lib/propertyConfig.js';
import AppShell from '../components/AppShell.jsx';
import PageHeader from '../components/PageHeader.jsx';
import Card from '../components/Card.jsx';
import Button from '../components/Button.jsx';
import ErrorState from '../components/ErrorState.jsx';
import PropertyChooser from '../components/PropertyChooser.jsx';
import PropertyConfigFields from '../components/PropertyConfigFields.jsx';
import { InactiveProperties, PropertyDetails, PropertyVisibility, RenameProperty } from '../components/PropertyManage.jsx';
import RateCard from '../components/RateCard.jsx';
import UtilitiesTab from '../components/UtilitiesTab.jsx';
import ConfigureColumns from '../components/ConfigureColumns.jsx';
import { ScreenSkeleton } from '../components/Spinner.jsx';

// The columns of the Master Sheet on the Rent page (owner only): which charges the rent sheet shows, their names and each unit's monthly amount.
function MasterSheetColumns({ property }) {
  const [open, setOpen] = useState(false);
  return (
    <Card title="Master Sheet columns">
      <p className="muted" style={{ fontSize: 14 }}>Choose the monthly charges that make up the bill of this property: rent, electricity, water, WiFi, dustbin and more. Set a monthly amount for each unit.</p>
      <Button variant="ghost" onClick={() => setOpen(true)}>Configure columns</Button>
      {open ? <ConfigureColumns propertyId={property.public_id} propertyName={property.name} onClose={() => setOpen(false)} /> : null}
    </Card>
  );
}

function SettingsForm({ property, config, canEdit }) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState(() => fromApiConfig(config));
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [saved, setSaved] = useState(false);

  const mutation = useMutation({
    mutationFn: (body) => updateConfig(property.public_id, body),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['config', property.public_id] }),
        queryClient.invalidateQueries({ queryKey: ['properties'] }),
      ]);
      setSaved(true);
    },
    onError: (err) => {
      const hit = fieldErrorFromApi(err.message);
      if (hit) setErrors({ [hit.field]: hit.message });
      setFormError(err.message);
    },
  });

  function setValue(key, value) {
    setSaved(false);
    setValues((v) => ({ ...v, [key]: value }));
  }

  function submit(e) {
    e.preventDefault();
    setFormError('');
    setSaved(false);
    const found = validateConfig(values);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    mutation.mutate(toApiConfig(values, { patch: true }));
  }

  return (
    <form className="stack wiz-form" onSubmit={submit} noValidate>
      <p className="inline-note" role="note">Changes apply to new bills and new tenancies, not to existing ones.</p>
      {canEdit ? null : <p className="inline-note" role="note">Only the owner can change these settings.</p>}
      {formError ? <div className="inline-error" role="alert">{formError}</div> : null}
      <Card>
        <PropertyConfigFields type={property.type} values={values} setValue={setValue} errors={errors} readOnly={!canEdit} />
      </Card>
      {canEdit ? (
        <div className="wiz-actions">
          <Button type="submit" block disabled={mutation.isPending}>{mutation.isPending ? 'Saving' : 'Save settings'}</Button>
          {saved ? <p className="saved-note" role="status">Saved. New bills and tenancies will use these settings.</p> : null}
        </div>
      ) : null}
    </form>
  );
}

export default function PropertySettings() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'rate-card' ? 'rate-card' : params.get('tab') === 'utilities' ? 'utilities' : 'settings';
  const { user } = useAuth();
  const { propertiesQuery, selected, propertyId, isAll, inactiveProperties } = useSelectedProperty();
  const canEdit = Boolean(user && user.role === 'owner');

  const configQuery = useQuery({
    queryKey: ['config', propertyId],
    queryFn: () => getConfig(propertyId),
    enabled: Boolean(propertyId),
  });

  const header = (
    <PageHeader
      eyebrow={selected ? selected.name : undefined}
      title="Property settings"
      tools={false}
      phoneSwitcher={false}
      onBack={() => navigate(window.history.state && window.history.state.idx > 0 ? -1 : '/home')}
    />
  );

  if (propertiesQuery.isPending || (propertyId && configQuery.isPending)) {
    return (
      <AppShell nav={false}>
        {header}
        <ScreenSkeleton />
      </AppShell>
    );
  }

  if (propertiesQuery.isError || configQuery.isError) {
    const q = propertiesQuery.isError ? propertiesQuery : configQuery;
    return (
      <AppShell nav={false}>
        {header}
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </AppShell>
    );
  }

  return (
    <AppShell nav={false}>
      {header}
      <div className={`wizard${tab !== 'settings' ? ' wide' : ''}`}>
        {isAll || !selected ? (
          selected === null && !isAll ? null : <PropertyChooser text="Settings belong to one property. Pick the property to open its settings." />
        ) : (
          <>
            <RenameProperty key={selected.public_id + selected.name} property={selected} />
            <div className="seg-tabs" role="tablist" aria-label="Property settings">
              {[['settings', 'Settings'], ['rate-card', 'Rate card'], ['utilities', 'Utilities']].map(([key, text]) => (
                <button key={key} type="button" role="tab" id={`tab-${key}`} aria-selected={tab === key} aria-controls={`panel-${key}`} className={`seg-tab${tab === key ? ' active' : ''}`}
                  onClick={() => setParams(key === 'settings' ? {} : { tab: key }, { replace: true })}>{text}</button>
              ))}
            </div>
            {tab === 'utilities' ? (
              <div role="tabpanel" id="panel-utilities" aria-labelledby="tab-utilities" className="rc-panel">
                <UtilitiesTab key={propertyId} property={selected} canEdit={canEdit} />
              </div>
            ) : tab === 'rate-card' ? (
              <div role="tabpanel" id="panel-rate-card" aria-labelledby="tab-rate-card" className="rc-panel">
                <RateCard key={propertyId} property={selected} config={configQuery.data.config} canEdit={canEdit} />
              </div>
            ) : (
              <div role="tabpanel" id="panel-settings" aria-labelledby="tab-settings" className="stack">
                <PropertyDetails key={`d-${propertyId}-${selected.updated_at}`} property={selected} />
                {canEdit ? <MasterSheetColumns key={`c-${propertyId}`} property={selected} /> : null}
                <SettingsForm key={propertyId} property={selected} config={configQuery.data.config} canEdit={canEdit} />
                {canEdit ? <PropertyVisibility key={`v-${propertyId}`} property={selected} /> : null}
              </div>
            )}
          </>
        )}
        <InactiveProperties properties={inactiveProperties} owner={canEdit} />
      </div>
    </AppShell>
  );
}
