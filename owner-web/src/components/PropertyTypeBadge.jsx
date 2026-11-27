import { PROPERTY_TYPE_LABEL } from '../lib/terms.js';

export default function PropertyTypeBadge({ type }) {
  const label = PROPERTY_TYPE_LABEL[type];
  if (!label) return null;
  return <span className="type-badge">{label}</span>;
}
