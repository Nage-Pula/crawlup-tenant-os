import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getWhatsAppBot, setWhatsAppBot } from '../api/whatsappBot.js';
import { Link } from 'react-router-dom';
import Card from './Card.jsx';
import Switch from './Switch.jsx';

// Integrations > WhatsApp. The owner's switch for the tenant bot (off by default). What tenants did with it shows in Activity.
// The bot only answers tenants of this account, and never moves money: a payment screenshot waits in Payments for the owner to confirm.
export default function WhatsAppBotCard() {
  const queryClient = useQueryClient();
  const [error, setError] = useState('');
  const query = useQuery({ queryKey: ['whatsapp-bot'], queryFn: getWhatsAppBot, retry: false });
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
            <Link className="tap-link" to="/activity?category=whatsapp">See what tenants did with the bot</Link>
          </>
        ) : query.isError ? null : <p className="muted">Loading</p>}
      </div>
    </Card>
  );
}
