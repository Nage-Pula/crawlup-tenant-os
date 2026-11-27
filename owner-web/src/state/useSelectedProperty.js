import { useCallback, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getStructure, listProperties } from '../api/properties.js';
import { termsForProperty } from '../lib/terms.js';

const KEY = 'crawlup_property';
const EVENT = 'crawlup:property';
export const ALL = 'all';

function readStored() {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function clearStoredProperty() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable */
  }
}

// The selected scope is "all" (every property, consolidated) or one property.
// Default: all when the owner has 2 or more properties, the single property when there is 1.
// The choice is remembered in localStorage (crawlup_property holds a property id or "all").
export function useSelectedProperty() {
  const [storedId, setStoredId] = useState(readStored);

  useEffect(() => {
    const sync = () => setStoredId(readStored());
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, []);

  const propertiesQuery = useQuery({ queryKey: ['properties'], queryFn: listProperties });
  const everyProperty = propertiesQuery.data?.properties ?? [];
  // A property marked inactive is hidden from the switcher and from every screen's scope; it stays in history and in the Inactive
  // group of the switcher and of Property settings.
  const properties = everyProperty.filter((p) => p.status !== 'inactive');
  const inactiveProperties = everyProperty.filter((p) => p.status === 'inactive');
  const canAll = properties.length >= 2;
  const storedProperty = properties.find((p) => p.public_id === storedId) || null;
  // A remembered property wins. Otherwise (nothing stored, "all", or a property that no longer exists) the default rule applies.
  const isAll = canAll && !storedProperty;
  const selected = isAll ? null : storedProperty || properties[0] || null;
  const propertyId = selected ? selected.public_id : null;
  const scope = isAll ? ALL : propertyId;

  const structureQuery = useQuery({
    queryKey: ['structure', propertyId],
    queryFn: () => getStructure(propertyId),
    enabled: Boolean(propertyId),
  });

  const select = useCallback((id) => {
    try {
      localStorage.setItem(KEY, id);
    } catch {
      /* storage unavailable */
    }
    setStoredId(id);
    window.dispatchEvent(new Event(EVENT));
  }, []);

  const terms = termsForProperty(selected);

  return { propertiesQuery, properties, inactiveProperties, selected, propertyId, isAll, canAll, scope, structureQuery, select, terms };
}
