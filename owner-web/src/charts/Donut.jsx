// segments: [{ value, color }]. center: { top, bottom } drawn in the hole. Geometry is in a square box of `box` units.
export default function Donut({
  segments,
  size = 100,
  box = 100,
  thickness = 14,
  center,
  topSize = 20,
  bottomSize = 8,
  label = 'Donut chart',
}) {
  const mid = box / 2;
  const r = box * 0.4;
  const c = 2 * Math.PI * r;
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  let offset = 0;
  return (
    <svg viewBox={`0 0 ${box} ${box}`} width={size} height={size} role="img" aria-label={label} style={{ maxWidth: '100%', flex: 'none' }}>
      <circle cx={mid} cy={mid} r={r} fill="none" stroke="#e1e7f2" strokeWidth={thickness} />
      {total > 0 &&
        segments.map((s, i) => {
          const len = (s.value / total) * c;
          const el = (
            <circle
              key={i}
              cx={mid}
              cy={mid}
              r={r}
              fill="none"
              stroke={s.color}
              strokeWidth={thickness}
              strokeDasharray={`${len} ${c - len}`}
              strokeDashoffset={-offset}
              strokeLinecap="butt"
              transform={`rotate(-90 ${mid} ${mid})`}
            />
          );
          offset += len;
          return el;
        })}
      {center ? (
        <>
          <text
            x={mid}
            y={center.bottom ? mid : mid + topSize * 0.35}
            dy={center.bottom ? -bottomSize * 0.1 : 0}
            textAnchor="middle"
            fontFamily="Space Grotesk, sans-serif"
            fontWeight="700"
            fontSize={topSize}
            fill="#0f2547"
          >
            {center.top}
          </text>
          {center.bottom ? (
            <text x={mid} y={mid + bottomSize * 1.6} textAnchor="middle" fontSize={bottomSize} fill="#4a5a73">
              {center.bottom}
            </text>
          ) : null}
        </>
      ) : null}
    </svg>
  );
}
