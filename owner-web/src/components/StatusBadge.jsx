import Badge from './Badge.jsx';

// What the API calls a charge (paid, partial, pending, overdue, void) in words an owner uses.
const WORDS = { paid: 'Paid', partial: 'Part paid', pending: 'Due', overdue: 'Overdue', void: 'Cancelled' };
const TONE = { paid: 'paid', partial: 'pending', pending: 'pending', overdue: 'overdue', void: '' };

export default function StatusBadge({ status }) {
  return <Badge tone={TONE[status] || ''}>{WORDS[status] || status}</Badge>;
}
