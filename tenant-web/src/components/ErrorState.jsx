import Button from './Button.jsx';
import Icon from './Icon.jsx';

export default function ErrorState({ error, onRetry, title = 'Something went wrong' }) {
  const message = (error && error.message) || 'Please try again.';
  return (
    <div className="card center-block" role="alert">
      <div className="logo-chip" aria-hidden="true" style={{ color: 'var(--red)' }}>
        <Icon name="alert" size={24} />
      </div>
      <h2>{title}</h2>
      <p className="muted">{message}</p>
      {onRetry ? <Button onClick={onRetry}>Try again</Button> : null}
    </div>
  );
}
