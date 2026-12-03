import Chip from './Chip.jsx';

// Day, month or year for analytics. Everything is shown in IST. The server default is month.
export const GRANULARITIES = [['day', 'Day'], ['month', 'Month'], ['year', 'Year']];

export default function GranularityPicker({ value, onChange }) {
  return (
    <div className="chips" role="group" aria-label="Group by" style={{ gap: 8 }}>
      {GRANULARITIES.map(([k, l]) => <Chip key={k} active={value === k} onClick={() => onChange(k)}>{l}</Chip>)}
    </div>
  );
}
