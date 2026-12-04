import { downloadFile, get, post } from './client.js';
import { qs } from './rent.js';

// Phase 4 monthly statement. propertyId is a property public id, or empty for every property.
export const getStatement = (month, propertyId) => get(`/reports/monthly-statement${qs({ month, propertyId })}`);
export const downloadStatement = (month, propertyId, format) => downloadFile(`/reports/monthly-statement${qs({ month, propertyId, format })}`, `statement-${month}.${format}`);
export const sendStatementWhatsapp = (month, propertyId) => post('/reports/monthly-statement/send-whatsapp', { month, ...(propertyId ? { propertyId } : {}) });
