import { useId } from 'react';
import { useElementWidth } from '../lib/useElementWidth.js';

// items: [{ label, value, highlight? }]. formatValue feeds the accessible summary, formatTop the label above highlighted bars.
export default function BarChart({ items, height = 124, label = 'Bar chart', formatValue = String, formatTop = null, maxBarWidth = 34, width = 326, fluid = false }) {
  const uid = useId();
  const [boxRef, w] = useElementWidth(width, fluid);
  const base = height - 24;
  const topPad = formatTop ? 18 : 6;
  const chartH = base - topPad;
  const max = Math.max(1, ...items.map((i) => i.value));
  const slot = w / items.length;
  const barW = Math.min(maxBarWidth, slot * 0.6);
  const summary = items.map((i) => `${i.label} ${formatValue(i.value)}`).join(', ');
  const svg = (
    <svg viewBox={`0 0 ${w} ${height}`} width="100%" role="img" aria-label={`${label}: ${summary}`} style={{ display: 'block', height: 'auto' }}>
      <defs>
        <linearGradient id={`${uid}b`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#5d93ee" />
          <stop offset="100%" stopColor="#c3d8fa" />
        </linearGradient>
        <linearGradient id={`${uid}o`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f37021" />
          <stop offset="100%" stopColor="#ffb46e" />
        </linearGradient>
      </defs>
      {items.map((item, i) => {
        const bh = Math.max(4, (item.value / max) * chartH);
        const cx = i * slot + slot / 2;
        const y = base - bh;
        return (
          <g key={`${item.label}-${i}`}>
            <rect x={cx - barW / 2} y={y} width={barW} height={bh} rx="8" fill={`url(#${item.highlight ? `${uid}o` : `${uid}b`})`} />
            {formatTop && item.highlight ? (
              <text x={cx} y={y - 5} textAnchor="middle" fontSize="11" fontWeight="600" fill="#0f2547">
                {formatTop(item.value)}
              </text>
            ) : null}
            <text x={cx} y={height - 6} textAnchor="middle" fontSize="11" fill="#4a5a73">
              {item.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
  return fluid ? <div ref={boxRef} style={{ width: '100%' }}>{svg}</div> : svg;
}
