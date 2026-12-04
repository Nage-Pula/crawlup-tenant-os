import { get, patch, post } from './client.js';
import { qs } from './rent.js';

// Phase 2 vacancy predictor. scope is "all" or a property public id.
export const getUpcomingVacancies = (scope, days = 30) => get(`/vacancies/upcoming${qs({ days, property_id: scope && scope !== 'all' ? scope : undefined })}`);
export const createVacancy = (body) => post('/vacancies', body);
// action: confirm | mark_relisted | cancel. planned_date only with confirm.
export const updateVacancy = (id, body) => patch(`/vacancies/${id}`, body);
