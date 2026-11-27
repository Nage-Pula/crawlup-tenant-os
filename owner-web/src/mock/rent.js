// Sample data for the Reports screen only (the other screens read the real API). Amounts are integer paise.
const COLLECTED = 34250000;
const PENDING = 4000000;
const OVERDUE = 2750000;

// The month summary of the Reports screen. Integer paise.
export const mockRentMonth = {
  month_label: 'November 2026',
  collected_paise: COLLECTED,
  pending_paise: PENDING,
  overdue_paise: OVERDUE,
  expected_paise: COLLECTED + PENDING + OVERDUE,
  dues_paise: PENDING + OVERDUE,
  collected_by_day: [0, 6500000, 6500000, 13700000, 13700000, 20200000, 27400000, COLLECTED],
  last_six_months: [
    { label: 'Jun', value_paise: 29000000 },
    { label: 'Jul', value_paise: 31000000 },
    { label: 'Aug', value_paise: 33500000 },
    { label: 'Sep', value_paise: 39000000 },
    { label: 'Oct', value_paise: 41000000 },
    { label: 'Nov', value_paise: COLLECTED, current: true },
  ],
};
