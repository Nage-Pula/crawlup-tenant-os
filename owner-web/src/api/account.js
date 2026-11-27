import { get, patch } from './client.js';

// Owners also get default_upi_vpa and payee_name (null when not set). Staff get neither.
export const getAccount = () => get('/account/me');

export const updateAccount = (body) => patch('/account/me', body);
