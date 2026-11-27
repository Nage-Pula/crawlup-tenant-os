import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Dialog } from './Dialog.jsx';

// Shown when the server refuses a create because the plan limit is reached. Nothing existing is affected: reading, payments and
// receipts carry on.
export default function PlanLimitModal() {
  const [info, setInfo] = useState(null);
  const qc = useQueryClient();
  useEffect(() => {
    const on = (e) => { setInfo(e.detail || {}); qc.invalidateQueries({ queryKey: ['usage'] }); };
    window.addEventListener('crawlup:plan-limit', on);
    return () => window.removeEventListener('crawlup:plan-limit', on);
  }, [qc]);
  if (!info) return null;
  return (
    <Dialog title="You have reached your plan limit" onClose={() => setInfo(null)}>
      <div className="stack">
        <p>Your {info.plan} plan covers {info.limit} units and {info.used} are in use, so one more can not be added.</p>
        <p className="muted">Everything you already have keeps working: tenants, rent, payments and receipts are not affected.</p>
        <div className="row" style={{ flexWrap: 'wrap', gap: 10 }}>
          <Link className="btn" to="/account" onClick={() => setInfo(null)}>See plans</Link>
          <button type="button" className="btn ghost" onClick={() => setInfo(null)}>Not now</button>
        </div>
      </div>
    </Dialog>
  );
}
