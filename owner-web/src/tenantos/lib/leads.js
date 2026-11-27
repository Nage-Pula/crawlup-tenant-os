import { API_BASE } from '../../api/client.js';

// The one place the site talks to the API: POST /api/v1/public/leads (no login). The simulators and tabs never call this.
export async function postLead({ name, email, phone, message, service, website = '' }) {
  const res = await fetch(`${API_BASE}/api/v1/public/leads`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit', referrerPolicy: 'no-referrer',
    body: JSON.stringify({ name: name.trim(), email: email.trim(), ...(phone && phone.trim() ? { phone: phone.trim() } : {}), message: message.trim(), service, consent: true, website }),
  });
  if (res.status === 429) throw new Error('Too many messages from this connection. Please try again later, or write to support@crawlup.in.');
  if (!res.ok) {
    let m = 'We could not send that. Please check the details, or write to support@crawlup.in.';
    try { m = (await res.json()).error || m; } catch { /* keep default */ }
    throw new Error(m);
  }
}

export const friendlyError = (err) => (err.message && !/fetch|network|load failed/i.test(err.message) ? err.message : 'We could not reach the server. Please try again, or write to support@crawlup.in.');
