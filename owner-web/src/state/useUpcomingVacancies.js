import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getUpcomingVacancies } from '../api/vacancies.js';
import { useSelectedProperty } from './useSelectedProperty.js';

// The vacancies of the selected scope within 30 days, shared by the dashboard widget and the Vacating Soon badges in Rooms (one request, cached).
// byBed and byUnit are keyed by public id, so a bed or a whole unit can ask "is this one leaving soon".
export function useUpcomingVacancies() {
  const { scope } = useSelectedProperty();
  const query = useQuery({
    queryKey: ['vacancies', 'upcoming', scope],
    queryFn: () => getUpcomingVacancies(scope, 30),
    enabled: Boolean(scope),
    staleTime: 60 * 1000,
    retry: false,
  });
  const maps = useMemo(() => {
    const byBed = new Map();
    const byUnit = new Map();
    for (const v of query.data ? query.data.vacancies : []) {
      if (v.unit.bed) byBed.set(v.unit.bed.public_id, v);
      else byUnit.set(v.unit.public_id, v);
    }
    return { byBed, byUnit };
  }, [query.data]);
  return { query, ...maps };
}
