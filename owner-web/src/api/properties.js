import { del, get, patch, post, put } from './client.js';

export const listProperties = () => get('/properties');

export const getStructure = (propertyId) => get(`/properties/${propertyId}/structure`);

export const createProperty = (body) => post('/properties', body);

export const addFloor = (buildingId, body) => post(`/buildings/${buildingId}/floors`, body);

export const addRoom = (floorId, body) => post(`/floors/${floorId}/rooms`, body);

export const listMeterGroups = (propertyId) => get(`/properties/${propertyId}/meter-groups`);

export const getConfig = (propertyId) => get(`/properties/${propertyId}/config`);

export const updateConfig = (propertyId, body) => patch(`/properties/${propertyId}/config`, body);

// scope is "all" or a property public id
export const getDashboard = (scope) => get(`/dashboard?property_id=${encodeURIComponent(scope)}`);

// Manage (Brick U6). The server decides what is allowed and answers 409 with the reason, which the screens show as it is.
export const updateProperty = (propertyId, body) => patch(`/properties/${propertyId}`, body);
export const deleteProperty = (propertyId) => del(`/properties/${propertyId}`);
export const addBuilding = (propertyId, body) => post(`/properties/${propertyId}/buildings`, body);
export const updateBuilding = (buildingId, body) => patch(`/buildings/${buildingId}`, body);
export const deleteBuilding = (buildingId) => del(`/buildings/${buildingId}`);
export const updateFloor = (floorId, body) => patch(`/floors/${floorId}`, body);
export const deleteFloor = (floorId) => del(`/floors/${floorId}`);
export const updateRoom = (roomId, body) => patch(`/rooms/${roomId}`, body);
export const deleteRoom = (roomId) => del(`/rooms/${roomId}`);
export const updateBed = (bedId, body) => patch(`/beds/${bedId}`, body);

// The rate card (Brick D1). Staff can read, only the owner can write.
export const getSharingRents = (propertyId) => get(`/properties/${propertyId}/sharing-rents`);
export const putSharingRents = (propertyId, sharingRents) => put(`/properties/${propertyId}/sharing-rents`, { sharing_rents: sharingRents });
export const listRecurring = (propertyId) => get(`/properties/${propertyId}/recurring-charges`);
export const addRecurring = (propertyId, body) => post(`/properties/${propertyId}/recurring-charges`, body);
export const updateRecurring = (propertyId, id, body) => patch(`/properties/${propertyId}/recurring-charges/${id}`, body);
export const deleteRecurring = (propertyId, id) => del(`/properties/${propertyId}/recurring-charges/${id}`);

// Owner graphs: six month rent collected vs pending, occupancy rate, payment verification breakdown (in house analytics).
export const getAnalyticsSummary = (scope, granularity = 'month') => get(`/analytics/summary?property_id=${encodeURIComponent(scope)}&granularity=${encodeURIComponent(granularity)}`);
