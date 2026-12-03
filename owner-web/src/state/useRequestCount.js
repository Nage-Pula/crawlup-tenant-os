import { useQuery } from '@tanstack/react-query';
import { countRequests } from '../api/requests.js';

// How many tenant requests are still open. Drives the badge next to Requests.
export function useRequestCount() {
  const query = useQuery({ queryKey: ['requests', 'count'], queryFn: countRequests, staleTime: 15 * 1000, refetchInterval: 60 * 1000 });
  return query.data ? query.data.count : 0;
}
