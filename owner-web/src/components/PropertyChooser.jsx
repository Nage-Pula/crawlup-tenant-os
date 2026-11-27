import { useSelectedProperty } from '../state/useSelectedProperty.js';
import Card from './Card.jsx';
import PropertyTypeBadge from './PropertyTypeBadge.jsx';

// Shown instead of a unit screen while the All properties view is on: units belong to one property, so pick one.
export default function PropertyChooser({ title = 'Pick a property', text }) {
  const { properties, select } = useSelectedProperty();
  return (
    <Card title={title}>
      <div className="stack" style={{ gap: 10 }}>
        {text ? <p className="muted">{text}</p> : null}
        {properties.map((p) => (
          <button key={p.public_id} type="button" className="sheet-item chooser-item" onClick={() => select(p.public_id)}>
            <span className="sheet-item-name">
              <strong>{p.name}</strong>
              {p.city ? <span className="muted"> ({p.city})</span> : null}
              <span className="muted chooser-count">{p.counts ? `${p.counts.units} ${p.counts.units === 1 ? 'unit' : 'units'}` : ''}</span>
            </span>
            <span className="sheet-item-tail"><PropertyTypeBadge type={p.type} /></span>
          </button>
        ))}
      </div>
    </Card>
  );
}
