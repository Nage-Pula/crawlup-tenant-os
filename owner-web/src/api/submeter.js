import { post } from './client.js';

// Phase 3 smart sub meter. scan sends the photo (multipart); bill takes the scan id back with the confirmed reading and rate.
export const scanSubmeter = (roomId, file, periodYm) => {
  const form = new FormData();
  form.append('room_id', roomId);
  if (periodYm) form.append('period_ym', periodYm);
  form.append('photo', file);
  return post('/utilities/submeter/scan', form);
};
export const billSubmeter = (body) => post('/utilities/submeter/bill', body);
