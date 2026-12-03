// Card grid used by the feature and segment sections.
// Desktop: a 3 column grid (3x2). Small screens: a swipeable two row strip (sideways scroll).
// Pure CSS, no scroll-linked animation, so the page scrolls normally.
export default function HorizontalScrollTrack({
  children,
  secondaryChildren = null,
  secondaryLabel = null,
  className = '',
  ariaLabel,
}) {
  return (
    <div className="hscroll-pin" aria-label={ariaLabel}>
      <div className="hscroll-sticky">
        <div className="hscroll-viewport" data-scroll-x data-fade-end>
          <div className={`hscroll-track ${className}`}>{children}</div>
        </div>
        {secondaryChildren ? (
          <div className="hscroll-secondary">
            {secondaryLabel ? <p className="bento-h hscroll-subh">{secondaryLabel}</p> : null}
            <div className="hscroll-viewport" data-scroll-x data-fade-end>
              <div className={`hscroll-track ${className}`}>{secondaryChildren}</div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
