import { useQuery } from '@tanstack/react-query';
import { getUsage } from '../api/rent.js';

// A quiet badge: "8 of 10 units used". Hidden when the plan has no limit. Amber from 80 percent, red at the limit.
export default function UsageMeter() {
  const q = useQuery({ queryKey: ['usage'], queryFn: getUsage, staleTime: 60 * 1000 });
  if (!q.data || q.data.limit === null || q.data.limit === undefined) return null;
  const { used, limit } = q.data;
  const tone = used >= limit ? 'overdue' : used >= limit * 0.8 ? 'pending' : '';
  return <span className={`badge usage-meter ${tone}`.trim()} title="Units on your plan">{used} of {limit} units used</span>;
}
