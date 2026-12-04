import { get, patch, post } from './client.js';
import { qs } from './rent.js';

// The notification bell and the header search (owner and staff).
export const listNotifications = (params) => get(`/notifications${qs(params)}`);
export const setNotificationRead = (id, isRead) => patch(`/notifications/${id}`, { is_read: isRead });
export const markAllNotificationsRead = () => post('/notifications/mark-all-read', {});
export const searchAll = (q) => get(`/search${qs({ q })}`);
