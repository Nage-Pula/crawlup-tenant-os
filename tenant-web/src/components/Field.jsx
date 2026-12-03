import { useId } from 'react';

export default function Field({ label, error, hint, children, ...inputProps }) {
  const id = useId();
  const describedBy = error ? `${id}-err` : hint ? `${id}-hint` : undefined;
  const control =
    children && typeof children === 'function'
      ? children({ id, 'aria-describedby': describedBy, 'aria-invalid': error ? 'true' : undefined })
      : (
        <input
          id={id}
          className="input"
          aria-describedby={describedBy}
          aria-invalid={error ? 'true' : undefined}
          {...inputProps}
        />
      );
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {control}
      {hint && !error ? <span id={`${id}-hint`} className="muted" style={{ fontSize: 14 }}>{hint}</span> : null}
      {error ? <span id={`${id}-err`} className="field-error" role="alert">{error}</span> : null}
    </div>
  );
}
