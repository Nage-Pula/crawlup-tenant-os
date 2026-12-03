export function Spinner({ label = 'Loading' }) {
  return (
    <div className="center-block" role="status" aria-live="polite">
      <div className="spinner" />
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function SkeletonBlock({ height = 80 }) {
  return <div className="skeleton" style={{ height }} aria-hidden="true" />;
}

export function ScreenSkeleton() {
  return (
    <div className="stack" role="status" aria-live="polite">
      <span className="sr-only">Loading</span>
      <SkeletonBlock height={140} />
      <SkeletonBlock height={90} />
      <SkeletonBlock height={110} />
    </div>
  );
}

export default Spinner;
