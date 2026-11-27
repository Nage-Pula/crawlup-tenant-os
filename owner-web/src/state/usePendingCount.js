import { useQuery } from '@tanstack/react-query';
import { countSubmissions } from '../api/payments.js';
import { useSelectedProperty } from './useSelectedProperty.js';

// How many payment claims wait for a decision, for the property chosen in the switcher (or all of them). Drives the badges.
export function usePendingCount() {
  const { scope } = useSelectedProperty();
  const query = useQuery({
    queryKey: ['submissions', 'count', scope],
    queryFn: () => countSubmissions(scope),
    enabled: Boolean(scope),
    staleTime: 15 * 1000,
    refetchInterval: 60 * 1000,
  });
  return query.data ? query.data.count : 0;
}
