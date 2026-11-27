import { useQuery } from '@tanstack/react-query';
import { countBills } from '../api/utilities.js';
import { useSelectedProperty } from './useSelectedProperty.js';

// How many utility bills wait for review, for the property chosen in the switcher (or all). Drives the Bills badge.
export function useBillCount() {
  const { scope } = useSelectedProperty();
  const query = useQuery({
    queryKey: ['bills', 'count', scope],
    queryFn: () => countBills(scope),
    enabled: Boolean(scope),
    staleTime: 15 * 1000,
    refetchInterval: 60 * 1000,
  });
  return query.data ? query.data.count : 0;
}
