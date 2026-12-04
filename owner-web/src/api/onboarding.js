import { del, get, patch, post } from './client.js';

// Owner: the onboarding form builder. Public: the form a new tenant opens (no login, nothing sent but the answers).
export const getFormCatalog = (propertyType) => get(`/onboarding-forms/catalog?property_type=${encodeURIComponent(propertyType || 'pg')}`);
export const listForms = () => get('/onboarding-forms');
export const createForm = (body) => post('/onboarding-forms', body);
export const updateForm = (id, body) => patch(`/onboarding-forms/${id}`, body);
export const deleteForm = (id) => del(`/onboarding-forms/${id}`);
export const listFormSubmissions = (id) => get(`/onboarding-forms/${id}/submissions`);
export const getTenantOnboarding = (tenantId) => get(`/tenants/${tenantId}/onboarding`);

export const getPublicJoin = (slug) => get(`/public/join/${encodeURIComponent(slug)}`, { auth: false });
export const sendPublicJoin = (slug, answers) => post(`/public/join/${encodeURIComponent(slug)}`, { answers }, { auth: false });
export const confirmSharedUnit = (tenantId) => post(`/tenants/${tenantId}/onboarding/confirm-unit`, {});
