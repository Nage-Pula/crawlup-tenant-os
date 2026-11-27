import Badge from './Badge.jsx';
import { formatPaise } from '../lib/money.js';

// One chip for what a tenant owes: overdue first, then due, otherwise paid up.
export default function DueBadge({ overdue = 0, pending = 0, hasTenancy = true }) {
  if (!hasTenancy) return <Badge>No unit</Badge>;
  if (overdue > 0) return <Badge tone="overdue">Overdue {formatPaise(overdue)}</Badge>;
  if (pending > 0) return <Badge tone="pending">Due {formatPaise(pending)}</Badge>;
  return <Badge tone="paid">Paid up</Badge>;
}
