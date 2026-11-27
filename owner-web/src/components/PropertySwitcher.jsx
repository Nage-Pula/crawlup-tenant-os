import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ALL, useSelectedProperty } from '../state/useSelectedProperty.js';
import { useAuth } from '../state/AuthContext.jsx';
import { useDismiss } from '../lib/useDismiss.js';
import { useMediaQuery } from '../lib/useMediaQuery.js';
import Icon from './Icon.jsx';
import PropertyTypeBadge from './PropertyTypeBadge.jsx';

const ALL_LABEL = 'All properties (consolidated)';

// The list of choices: All properties first (only when there are 2 or more), then every property with its type badge and city.
function Choices({ onPick, onNavigate }) {
  const { properties, inactiveProperties, propertyId, isAll, canAll, select, selected } = useSelectedProperty();
  const { user } = useAuth();
  const owner = user && user.role === 'owner';

  const pick = (id) => {
    select(id);
    onPick();
  };

  return (
    <>
      {canAll ? (
        <button type="button" role="option" aria-selected={isAll} className="switch-choice" onClick={() => pick(ALL)}>
          <span className="sc-name"><strong>{ALL_LABEL}</strong></span>
          {isAll ? <Icon name="check" size={18} /> : null}
        </button>
      ) : null}
      {properties.map((p) => (
        <button
          key={p.public_id}
          type="button"
          role="option"
          aria-selected={!isAll && p.public_id === propertyId}
          className="switch-choice"
          onClick={() => pick(p.public_id)}
        >
          <span className="sc-name">
            <strong>{p.name}</strong>
            {p.city ? <span className="muted"> ({p.city})</span> : null}
          </span>
          <span className="sc-tail">
            <PropertyTypeBadge type={p.type} />
            {!isAll && p.public_id === propertyId ? <Icon name="check" size={18} /> : null}
          </span>
        </button>
      ))}
      <div className="switch-foot">
        {inactiveProperties.length > 0 ? (
          <details className="inactive-group switch-inactive">
            <summary>Inactive properties ({inactiveProperties.length})</summary>
            <ul className="inactive-list">
              {inactiveProperties.map((p) => (
                <li key={p.public_id}>
                  <Link to="/properties/settings" className="switch-link wrap-any" onClick={onNavigate}>
                    {p.name}{p.city ? ` (${p.city})` : ''}
                  </Link>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {selected ? (
          <Link to="/properties/settings" className="switch-link" onClick={onNavigate}>
            <Icon name="settings" size={18} />
            Property settings
          </Link>
        ) : null}
        {owner ? (
          <Link to="/properties/new" state={{ from: 'switcher' }} className="switch-link" onClick={onNavigate}>
            <Icon name="plus" size={18} />
            Add property
          </Link>
        ) : null}
      </div>
    </>
  );
}

function triggerLabel(selected, isAll) {
  if (isAll) return 'All properties';
  if (!selected) return 'Properties';
  return `${selected.name}${selected.city ? `, ${selected.city}` : ''}`;
}

// The switcher of the header. Desktop and tablet: a popover under the button. Phone: a bottom sheet.
// It is the same list everywhere, remembered in localStorage, and it never shows an Add item to staff.
export default function PropertySwitcher({ className = '' }) {
  const wide = useMediaQuery('(min-width: 768px)');
  const { selected, isAll, properties } = useSelectedProperty();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open && wide, close);

  useEffect(() => {
    if (!open || wide) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, wide, close]);

  if (properties.length === 0) return null;
  const label = triggerLabel(selected, isAll);

  return (
    <div className={`prop-menu ${className}`.trim()} ref={ref}>
      <button
        type="button"
        className={`switcher${wide ? ' desk' : ''}`}
        aria-haspopup={wide ? 'listbox' : 'dialog'}
        aria-expanded={open}
        aria-label={`Property: ${label}. Change`}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="building" size={18} />
        <span className="ellipsis" title={label}>{label}</span>
        {selected && !isAll ? <PropertyTypeBadge type={selected.type} /> : null}
        <Icon name="chevronDown" size={16} />
      </button>
      {open && wide ? (
        <div className="prop-list" role="listbox" aria-label="Choose property">
          <Choices onPick={close} onNavigate={close} />
        </div>
      ) : null}
      {open && !wide ? (
        <div className="sheet-backdrop" onClick={close}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label="Choose property" onClick={(e) => e.stopPropagation()}>
            <div className="row between">
              <h2 style={{ fontSize: 18 }}>Your properties</h2>
              <button type="button" className="icon-btn" aria-label="Close" onClick={close}>
                <Icon name="x" />
              </button>
            </div>
            <div className="switch-list" role="listbox" aria-label="Choose property">
              <Choices onPick={close} onNavigate={close} />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
