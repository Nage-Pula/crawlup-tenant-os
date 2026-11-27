import { get, patch, post } from './client.js';

// Owner only. The reply of the list also carries abilities: { can: [text], cannot: [text] }, the one list of what staff may do.
export const listStaff = () => get('/staff');
export const addStaff = (body) => post('/staff', body);
export const updateStaff = (staffId, body) => patch(`/staff/${staffId}`, body);
// A new authenticator QR for one staff member. The old app stops working at once.
export const staffAuthenticator = (staffId) => post(`/staff/${staffId}/authenticator`, {});
