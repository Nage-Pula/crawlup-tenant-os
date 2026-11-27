import { useId } from 'react';

// An on or off setting. The whole row is the tap target (44px tall at least), the visible track is only the picture.
export default function Switch({ label, hint, checked, onChange, disabled = false }) {
  const id = useId();
  return (
    <div className="switch-row">
      <div className="switch-text">
        <span id={`${id}-label`} className="switch-label">{label}</span>
        {hint ? <span id={`${id}-hint`} className="muted switch-hint">{hint}</span> : null}
      </div>
      <button
        type="button"
        role="switch"
        className="switch-btn"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        aria-describedby={hint ? `${id}-hint` : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      >
        <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
      </button>
    </div>
  );
}
