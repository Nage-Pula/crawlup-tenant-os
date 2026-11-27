import { get, post } from './client.js';

// Self hosted OCR (Brick OCR1). Every scan only prefills: nothing is saved by a scan except the text of an agreement.
// When the service is down the answer is { ocr_available: false } and the person types the values by hand.
const form = (file, fields = {}) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v) f.append(k, v);
  f.append('file', file);
  return f;
};

export const getOcrStatus = () => get('/ocr/status');
export const scanPayment = (file, tenancyId) => post('/ocr/scan-payment', form(file, { tenancy_id: tenancyId }));
export const scanId = (file) => post('/ocr/scan-id', form(file));
export const scanBill = (file, utilityAccountId) => post('/ocr/scan-bill', form(file, { utility_account_id: utilityAccountId }));
export const scanDocument = (file, tenancyId) => post('/ocr/scan-document', form(file, { tenancy_id: tenancyId }));
export const getDocumentText = (tenancyId) => get(`/tenancies/${tenancyId}/document-text`);
