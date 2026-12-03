import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getWhatsAppBot, setWhatsAppBot } from '../api/whatsappBot.js';
import { formatIstDate, formatIstTime } from '../lib/datetime.js';
import Card from './Card.jsx';
import Switch from './Switch.jsx';

// Integrations > WhatsApp. The owner's switch for the tenant bot (off by default) and what tenants did with it lately.
// The bot only answers tenants of this account, and never moves money: a payment screenshot waits in Payments for the owner to confirm.
export default function WhatsAppBotCard() {
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const query = useQuery({ queryKey: ['whatsapp-bot'], queryFn: getWhatsAppBot, refetchInterval: 30000, retry: false });
  const toggle = useMutation({
    mutationFn: setWhatsAppBot,
    onSuccess: (data) => { setError(''); queryClient.setQueryData(['whatsapp-bot'], data); },
    onError: (err) => setError(err.message),
  });
  const data = query.data;

  return (
    <Card title="WhatsApp tenant bot">
      <div className="stack">
        {query.isError ? <div className="inline-error" role="alert">Could not load the bot settings. {query.error && query.error.message}</div> : null}
        {data ? (
          <>
            <Switch
              label="Let tenants help themselves on WhatsApp"
              hint="Tenants message your WhatsApp number HI to see their dues and your UPI id, send a payment screenshot, raise a complaint or give a move out date. Payments still wait for you to confirm."
              checked={Boolean(data.enabled)}
              disabled={toggle.isPending}
              onChange={(v) => { setError(''); toggle.mutate(v); }}
            />
            {data.enabled && !data.whatsapp_configured ? (
              <p className="inline-note" role="note">WhatsApp is not set up on this server yet, so the bot cannot reply. Ask your platform admin to add the WhatsApp settings.</p>
            ) : null}
            {error ? <div className="inline-error" role="alert">{error}</div> : null}
            <h3 className="bot-activity-title">Recent bot activity</h3>
            {data.activity.length === 0 ? (
              <p className="muted">Nothing yet. When a tenant uses the bot, it shows here.</p>
            ) : (
              <ul className="bot-activity" aria-label="Recent bot activity">
                {data.activity.map((a) => (
                  <li key={a.public_id} className={`bot-activity-row${a.level === 'error' || a.level === 'warn' ? ' is-warn' : ''}`}>
                    <div className="bot-activity-text">
                      <strong>{a.label}</strong>
                      <span className="muted">{a.message}</span>
                    </div>
                    <time className="muted bot-activity-time" dateTime={a.at}>{formatIstDate(a.at)}, {formatIstTime(a.at)}</time>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : query.isError ? null : <p className="muted">Loading</p>}
      </div>
    </Card>
  );
}
