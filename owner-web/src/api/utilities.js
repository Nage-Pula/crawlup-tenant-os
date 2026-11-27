import { get, getBlob, patch, post } from './client.js';
import { qs } from './rent.js';

// Utilities and bills (Brick E1). scope is "all" or a property public id.
export const getUtilities = (propertyId) => get(`/properties/${propertyId}/utilities`);
export const patchUtilities = (propertyId, body) => patch(`/properties/${propertyId}/utilities`, body);
export const generateFixed = (propertyId) => post(`/properties/${propertyId}/utility-bills/generate-fixed`, {});

export const listReadings = (accountId) => get(`/utility-accounts/${accountId}/readings`);
export const postReading = (accountId, form) => post(`/utility-accounts/${accountId}/readings`, form);
export const getSplitPreview = (accountId, params) => get(`/utility-accounts/${accountId}/split-preview${qs(params)}`);
export const getPayLink = (accountId) => get(`/utility-accounts/${accountId}/pay-link`);

export const listBills = (params) => get(`/utility-bills${qs(params)}`);
export const countBills = (scope) => get(`/utility-bills/count${qs({ property_id: scope })}`);
export const getBill = (id) => get(`/utility-bills/${id}`);
export const getBillShares = (id) => get(`/utility-bills/${id}/shares`);
export const createBill = (form) => post('/utility-bills', form);
export const updateBill = (id, body) => patch(`/utility-bills/${id}`, body);
export const distributeBill = (id, body) => post(`/utility-bills/${id}/distribute`, body);
export const rejectBill = (id, reason) => post(`/utility-bills/${id}/reject`, reason ? { reason } : {});
export const reverseBill = (id, reason) => post(`/utility-bills/${id}/reverse`, { reason });
export const fetchBillFile = (id) => getBlob(`/utility-bills/${id}/file`);
