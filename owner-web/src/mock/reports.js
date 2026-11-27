import { mockRentMonth } from './rent.js';

// Sample data shaped like a future reports API. Amounts are integer paise, occupancy is a whole percent.
export const mockReports = {
  months: ['Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'],
  collected_paise: [
    24000000, 25500000, 26000000, 27500000, 27000000, 28500000,
    29000000, 31000000, 33500000, 39000000, 41000000, mockRentMonth.collected_paise,
  ],
  occupancy_pct: [62, 64, 66, 65, 69, 71, 72, 74, 77, 80, 82, 83],
  average_occupancy_pct: 72,
  cards: [
    { key: 'rent', icon: 'wallet', title: 'Rent collection', text: 'Month by month collections with payment modes.' },
    { key: 'occupancy', icon: 'bed', title: 'Occupancy', text: 'Occupied and vacant beds for every room.' },
    { key: 'dues', icon: 'alert', title: 'Dues and overdue', text: 'Tenants with pending or overdue rent.' },
    { key: 'tenants', icon: 'tenants', title: 'Tenant list', text: 'All tenants with room, bed and contact details.' },
  ],
};
