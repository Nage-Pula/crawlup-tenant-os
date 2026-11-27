import { useEffect, useState } from 'react';
import { fetchBillFile } from '../api/utilities.js';
import Button from './Button.jsx';
import Icon from './Icon.jsx';
import { Dialog } from './Dialog.jsx';

// Opens the document of a bill, or the photo of a meter. It sits behind the login, so it is fetched with the token and shown from a
// blob address (a picture in a dialog, a PDF in a new tab). Used on the Bills screen and on the tenant's charges.
export default function BillFile({ billId, label = 'View the bill', className = 'small' }) {
  const [state, setState] = useState({ phase: 'idle', url: null, type: '', error: '' });

  useEffect(() => () => { if (state.url) URL.revokeObjectURL(state.url); }, [state.url]);

  async function open() {
    setState({ phase: 'loading', url: null, type: '', error: '' });
    try {
      const blob = await fetchBillFile(billId);
      const url = URL.createObjectURL(blob);
      if (blob.type === 'application/pdf') {
        window.open(url, '_blank', 'noopener');
        setState({ phase: 'idle', url, type: blob.type, error: '' });
      } else {
        setState({ phase: 'shown', url, type: blob.type, error: '' });
      }
    } catch (err) {
      setState({ phase: 'error', url: null, type: '', error: err.message || 'The file could not be opened.' });
    }
  }

  return (
    <>
      <Button variant="ghost" className={className} disabled={state.phase === 'loading'} onClick={open}>
        <Icon name="camera" size={18} />
        {state.phase === 'loading' ? 'Opening' : label}
      </Button>
      {state.phase === 'error' ? <span className="field-error" role="alert">{state.error}</span> : null}
      {state.phase === 'shown' ? (
        <Dialog title={label} onClose={() => setState({ phase: 'idle', url: null, type: '', error: '' })}>
          <div className="stack dlg-body">
            <img className="bill-file-img" src={state.url} alt={label} />
          </div>
        </Dialog>
      ) : null}
    </>
  );
}
