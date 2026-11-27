import { useId } from 'react';
import { useElementWidth } from '../lib/useElementWidth.js';

// values: numbers, labels: x axis labels. Soft orange area under an orange line, geometry in a width x height box.
export default function LineChart({ values, labels, width: widthProp = 420, height = 200, label = 'Line chart', formatValue = String, suffix = '', fluid = false }) {
  const gid = useId();
  const [boxRef, w] = useElementWidth(widthProp, fluid);
  const width = w;
  const padX = 22;
  const top = 14;
  const base = height - 26;
  if (!values || values.length < 2) return null;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const lo = Math.max(0, Math.floor((min - 10) / 10) * 10);
  const hi = Math.max(lo + 10, Math.ceil(max / 10) * 10);
  const step = (width - padX * 2) / (values.length - 1);
  const pts = values.map((v, i) => [padX + i * step, base - ((v - lo) / (hi - lo)) * (base - top)]);
  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  const area = `${line} L${pts[pts.length - 1][0].toFixed(1)} ${base} L${pts[0][0].toFixed(1)} ${base} Z`;
  const summary = values.map((v, i) => `${labels[i]} ${formatValue(v)}${suffix}`).join(', ');
  const grid = [0, 0.5, 1].map((t) => base - t * (base - top));
  const svg = (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label={`${label}: ${summary}`} style={{ display: 'block', height: 'auto' }}>
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f37021" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#f37021" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      {grid.map((y) => (
        <line key={y} x1={padX} x2={width - padX} y1={y} y2={y} stroke="#e1e7f2" strokeWidth="1" />
      ))}
      <path d={area} fill={`url(#${gid})`} />
      <path d={line} fill="none" stroke="#f37021" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      {pts.map((p, i) => (
        <circle key={i} cx={p[0]} cy={p[1]} r={i === pts.length - 1 ? 4.5 : 3} fill="#fff" stroke="#f37021" strokeWidth="2" />
      ))}
      {labels.map((l, i) => (
        <text key={`${l}-${i}`} x={pts[i][0]} y={height - 7} textAnchor="middle" fontSize="11" fill="#4a5a73">
          {l}
        </text>
      ))}
    </svg>
  );
  return fluid ? <div ref={boxRef} style={{ width: '100%' }}>{svg}</div> : svg;
}
