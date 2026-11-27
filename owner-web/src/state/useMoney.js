import { useQueryClient } from '@tanstack/react-query';

// After any change that moves money or a tenancy, everything that shows it is read again.
const KEYS = ['tenants', 'tenant', 'tenancy', 'payment', 'payments', 'dues', 'dashboard', 'structure', 'activity', 'properties', 'submissions', 'bills'];

export function useRefreshMoney() {
  const queryClient = useQueryClient();
  return () => Promise.all(KEYS.map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
}
