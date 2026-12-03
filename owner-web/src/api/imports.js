import { downloadFile, get, patch, post } from './client.js';
import { qs } from './rent.js';

// Bulk import (Brick IM1). Nothing is saved until commitImport.
export function uploadImport(file, { propertyId, mode, onExisting }) {
  const f = new FormData();
  f.append('property_id', propertyId);
  f.append('mode', mode);
  if (onExisting) f.append('on_existing', onExisting);
  f.append('file', file);
  return post('/imports', f);
}
export const getImport = (id) => get(`/imports/${id}`);
export const listImportRows = (id, params) => get(`/imports/${id}/rows${qs(params)}`);
export const saveMapping = (id, mapping, remember) => patch(`/imports/${id}/mapping`, { mapping, remember });
export const commitImport = (id, body) => post(`/imports/${id}/commit`, body);
export const reverseImport = (id, reason) => post(`/imports/${id}/reverse`, { reason });
export const downloadTemplate = (propertyId, mode, format) => downloadFile(`/imports/template${qs({ property_id: propertyId, mode, format })}`, `import-template.${format}`);
export const downloadResult = (id, kind) => downloadFile(`/imports/${id}/${kind}`, kind);

// Properties and rooms imports (Part 3). kind is 'properties' or 'rooms'; rooms also need the property. Nothing is saved until commitStructureImport.
export function uploadStructureImport(file, { kind, propertyId }) {
  const f = new FormData();
  f.append('kind', kind);
  if (kind === 'rooms') f.append('property_id', propertyId);
  f.append('file', file);
  return post('/structure-imports', f);
}
export const getStructureImport = (id) => get(`/structure-imports/${id}`);
export const listStructureRows = (id, params) => get(`/structure-imports/${id}/rows${qs(params)}`);
export const saveStructureMapping = (id, mapping) => patch(`/structure-imports/${id}/mapping`, { mapping });
export const commitStructureImport = (id, body) => post(`/structure-imports/${id}/commit`, body);
export const downloadStructureTemplate = (kind, propertyId, format) => downloadFile(`/structure-imports/template${qs({ kind, property_id: kind === 'rooms' ? propertyId : undefined, format })}`, `import-template.${format}`);
export const downloadStructureFile = (id, file) => downloadFile(`/structure-imports/${id}/${file}`, file);
