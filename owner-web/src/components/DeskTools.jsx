import Icon from './Icon.jsx';
import PropertySwitcher from './PropertySwitcher.jsx';

export default function DeskTools() {
  return (
    <div className="desk-tools">
      <div className="desk-search">
        <Icon name="search" size={18} />
        <input type="search" aria-label="Search" placeholder="Search tenants, rooms" disabled title="Search is coming soon" />
      </div>
      <PropertySwitcher />
      <button type="button" className="icon-btn" aria-label="Notifications">
        <Icon name="bell" size={20} />
        <span className="dot-badge" aria-hidden="true" />
      </button>
    </div>
  );
}
