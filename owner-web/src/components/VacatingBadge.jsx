import { daysText } from '../lib/vacancy.js';

// A small "Vacating soon" tag for a bed or a unit that has a move out notice. It reads the notice, it never changes the bed.
export default function VacatingBadge({ vacancy, compact = false }) {
  if (!vacancy) return null;
  const when = daysText(vacancy.days_remaining);
  return (
    <span className={`vacating-badge${compact ? ' compact' : ''}`} title={`Vacating soon: moving out ${vacancy.expected_vacate_date}`} data-testid="vacating-badge">
      {compact ? 'Soon' : `Vacating soon, ${when}`}
    </span>
  );
}
