import PropertySwitcher from './PropertySwitcher.jsx';
import OmniSearch from './OmniSearch.jsx';
import NotificationBell from './NotificationBell.jsx';

export default function DeskTools() {
  return (
    <div className="desk-tools">
      <OmniSearch />
      <PropertySwitcher />
      <NotificationBell />
    </div>
  );
}
