import { useEffect, useId, useRef, useState } from 'react';
import Button from './Button.jsx';
import Field from './Field.jsx';
import Icon from './Icon.jsx';

// A bottom sheet on a phone and a centred card on a wide screen (the .sheet styles). Escape and a tap outside close it,
// unless something is being saved. The first control gets focus.
export function Dialog({ title, onClose, busy = false, children }) {
  const titleId = useId();
  const ref = useRef(null);

  useEffect(() => {
    const first = ref.current && ref.current.querySelector('input, select, textarea, button:not([data-skip-focus])');
    if (first) first.focus();
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, busy]);

  return (
    <div className="sheet-backdrop dlg-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <div className="sheet dlg" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref} onClick={(e) => e.stopPropagation()}>
        <div className="row between">
          <h2 id={titleId} style={{ fontSize: 18 }} className="wrap-any">{title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" data-skip-focus disabled={busy} onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

// A question with a yes. onConfirm may throw (the message is shown). fallback offers a safer action when the server refuses:
// { when: (error) => boolean, label, run } for example "Mark inactive instead" after a delete that is refused for its history.
export function ConfirmDialog({ title, children, confirmLabel = 'Confirm', danger = false, onConfirm, onCancel, fallback = null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function run(fn, andClose = true) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (andClose) onCancel(true);
    } catch (err) {
      setError(err && err.message ? err : { message: 'Something went wrong. Try again.' });
    } finally {
      setBusy(false);
    }
  }

  const offerFallback = Boolean(fallback && error && fallback.when(error));
  return (
    <Dialog title={title} onClose={() => onCancel(false)} busy={busy}>
      <div className="stack dlg-body">
        {children ? <div className="stack" style={{ gap: 8 }}>{children}</div> : null}
        {error ? <div className="inline-error" role="alert">{error.message}</div> : null}
        <div className="dlg-actions">
          {offerFallback ? (
            <Button block disabled={busy} onClick={() => run(fallback.run)}>{busy ? 'Please wait' : fallback.label}</Button>
          ) : (
            <Button block variant={danger ? 'danger' : ''} disabled={busy} onClick={() => run(onConfirm)}>{busy ? 'Please wait' : confirmLabel}</Button>
          )}
          <Button block variant="ghost" disabled={busy} onClick={() => onCancel(false)}>{offerFallback ? 'Close' : 'Cancel'}</Button>
        </div>
      </div>
    </Dialog>
  );
}

// One text field: rename a floor, a building or a property, add a floor or a building.
export function NameDialog({ title, label, initial = '', confirmLabel = 'Save', maxLength = 100, onSubmit, onCancel }) {
  const [value, setValue] = useState(initial);
  const [fieldError, setFieldError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    const text = value.trim();
    if (!text) {
      setFieldError('Enter a name.');
      return;
    }
    setFieldError('');
    setBusy(true);
    setError('');
    try {
      await onSubmit(text);
      onCancel(true);
    } catch (err) {
      setError((err && err.message) || 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={title} onClose={() => onCancel(false)} busy={busy}>
      <form className="stack dlg-body" onSubmit={submit} noValidate>
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <Field label={label} error={fieldError} value={value} maxLength={maxLength} autoComplete="off" onChange={(e) => setValue(e.target.value)} />
        <div className="dlg-actions">
          <Button type="submit" block disabled={busy}>{busy ? 'Saving' : confirmLabel}</Button>
          <Button block variant="ghost" disabled={busy} onClick={() => onCancel(false)}>Cancel</Button>
        </div>
      </form>
    </Dialog>
  );
}

// A list of actions to pick one from (the menu of a unit, of a floor).
export function ActionSheet({ title, actions, onClose }) {
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="stack dlg-body" style={{ gap: 0 }}>
        {actions.filter((a) => !a.hidden).map((a) => (
          <button
            key={a.key}
            type="button"
            className={`sheet-item${a.danger ? ' danger-item' : ''}`}
            onClick={() => {
              onClose();
              a.onClick();
            }}
          >
            <span className="row" style={{ gap: 10 }}>{a.icon ? <Icon name={a.icon} size={20} /> : null}{a.label}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
