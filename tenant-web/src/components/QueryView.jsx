import ErrorState from './ErrorState.jsx';
import { ScreenSkeleton } from './Spinner.jsx';

// Loading, error, then the content. One retry per screen.
export default function QueryView({ query, children }) {
  if (query.isPending) return <ScreenSkeleton />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  return children(query.data);
}
