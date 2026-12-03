import Icon from './Icon.jsx';

export default function EmptyState({ icon = 'building', title, text, action }) {
  return (
    <div className="card center-block">
      <div className="logo-chip boxed" aria-hidden="true">
        <Icon name={icon} size={24} />
      </div>
      <h2>{title}</h2>
      {text ? <p className="muted">{text}</p> : null}
      {action}
    </div>
  );
}
