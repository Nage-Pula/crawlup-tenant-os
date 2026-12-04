import { useCallback, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { listNotifications, markAllNotificationsRead, setNotificationRead } from '../api/notifications.js';
import { useDismiss } from '../lib/useDismiss.js';
import { formatIstDay, formatIstTime } from '../lib/datetime.js';
import Icon from './Icon.jsx';

const ICON = { payment: 'wallet', ticket: 'message', sla: 'bell', vacate: 'tenants', room_alert: 'bell', onboarding: 'tenants' };

// The header bell. The badge is the unread count (polled every 30 seconds and when the tab is focused). The panel has All and Unread tabs, a dot on every
// row that flips it between read and unread, and Mark all read. A click on the row opens its page and marks it read.
export default function NotificationBell() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState('all');
  const ref = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);

  const badge = useQuery({ queryKey: ['notifications', 'all'], queryFn: () => listNotifications({ filter: 'all', limit: 30 }), refetchInterval: 30000, refetchOnWindowFocus: true, retry: false });
  const unreadTab = useQuery({ queryKey: ['notifications', 'unread'], queryFn: () => listNotifications({ filter: 'unread', limit: 30 }), enabled: open && tab === 'unread', retry: false });
  const shown = tab === 'unread' ? unreadTab : badge;
  const count = badge.data ? badge.data.unread_count : 0;
  const items = shown.data ? shown.data.items : [];

  const refresh = () => qc.invalidateQueries({ queryKey: ['notifications'] });
  const toggle = useMutation({ mutationFn: ({ id, isRead }) => setNotificationRead(id, isRead), onSuccess: refresh });
  const markAll = useMutation({ mutationFn: markAllNotificationsRead, onSuccess: refresh });

  function openItem(n) {
    if (!n.is_read) toggle.mutate({ id: n.public_id, isRead: true });
    setOpen(false);
    if (n.target_url) navigate(n.target_url);
  }

  return (
    <div className="bell" ref={ref}>
      <button type="button" className="icon-btn bell-btn" aria-label={count > 0 ? `Notifications, ${count} unread` : 'Notifications'} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon name="bell" size={20} />
        {count > 0 ? <span className="bell-count" aria-hidden="true">{count > 99 ? '99+' : count}</span> : null}
      </button>
      {open ? (
        <div className="bell-panel" role="dialog" aria-label="Notifications">
          <div className="bell-head">
            <div className="bell-tabs" role="tablist" aria-label="Show">
              {[['all', 'All'], ['unread', count > 0 ? `Unread (${count})` : 'Unread']].map(([key, label]) => (
                <button key={key} type="button" role="tab" aria-selected={tab === key} className={`bell-tab${tab === key ? ' on' : ''}`} onClick={() => setTab(key)}>{label}</button>
              ))}
            </div>
            <button type="button" className="bell-markall" disabled={count === 0 || markAll.isPending} onClick={() => markAll.mutate()}>Mark all read</button>
          </div>
          <div className="bell-list">
            {shown.isPending ? <p className="bell-empty" role="status">Loading</p> : null}
            {shown.isError ? <p className="bell-empty" role="alert">Could not load notifications.</p> : null}
            {shown.data && items.length === 0 ? <p className="bell-empty" role="status">{tab === 'unread' ? 'You are all caught up.' : 'Nothing yet. New payments, tickets and alerts show here.'}</p> : null}
            {items.map((n) => (
              <div key={n.public_id} className={`bell-row${n.is_read ? '' : ' unread'}`}>
                <button type="button" className={`bell-dot${n.is_read ? '' : ' on'}`} aria-label={n.is_read ? 'Mark as unread' : 'Mark as read'} title={n.is_read ? 'Mark as unread' : 'Mark as read'} disabled={toggle.isPending}
                  onClick={() => toggle.mutate({ id: n.public_id, isRead: !n.is_read })}><span /></button>
                <button type="button" className="bell-body" onClick={() => openItem(n)}>
                  <span className="bell-ico" aria-hidden="true"><Icon name={ICON[n.category] || 'bell'} size={16} /></span>
                  <span className="bell-text">
                    <span className="bell-title">{n.title}</span>
                    {n.body ? <span className="bell-sub">{n.body}</span> : null}
                    <span className="bell-time">{formatIstDay(n.created_at)} {formatIstTime(n.created_at)}</span>
                  </span>
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
