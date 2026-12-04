// Ticket priorities and the SLA pill. The server sends sla.due_at; the countdown is worked out here against the clock so the pill stays live.
export const PRIORITIES = [
  { key: 'P1', name: 'Urgent', hours: 2 },
  { key: 'P2', name: 'High', hours: 6 },
  { key: 'P3', name: 'Normal', hours: 24 },
];
export const priorityOf = (key) => PRIORITIES.find((p) => p.key === key) || PRIORITIES[1];

export function spanText(minutes) {
  const m = Math.abs(Math.round(minutes));
  if (m < 1) return 'under 1m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h >= 48) return `${Math.floor(h / 24)}d`;
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

// { tone: 'ok' | 'soon' | 'late' | 'done', text }. Green on track, amber in the last quarter of the window (or 30 minutes), rose once breached.
export function slaPill(ticket, now = Date.now()) {
  const sla = ticket.sla;
  if (!sla || sla.state === 'done' || ticket.status === 'resolved' || ticket.status === 'closed') return { tone: 'done', text: ticket.status === 'closed' ? 'Closed' : 'Resolved' };
  if (!sla.due_at) return { tone: 'ok', text: 'On track' };
  const left = (new Date(sla.due_at).getTime() - now) / 60000;
  if (left < 0) return { tone: 'late', text: `Breached ${spanText(left)} ago` };
  const window = priorityOf(ticket.priority).hours * 60;
  return left <= Math.max(30, window / 4) ? { tone: 'soon', text: `Due in ${spanText(left)}` } : { tone: 'ok', text: `${spanText(left)} left` };
}
