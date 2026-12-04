import { useCallback, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../state/AuthContext.jsx';
import { initials } from '../lib/initials.js';
import { useDismiss } from '../lib/useDismiss.js';
import { TENANT_LOGIN_URL } from '../tenantos/config.js';
import { useInstall } from '../lib/install.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { usePendingCount } from '../state/usePendingCount.js';
import { useBillCount } from '../state/useBillCount.js';
import { useRequestCount } from '../state/useRequestCount.js';
import Icon from './Icon.jsx';

const ITEMS = [
  { to: '/home', label: 'Dashboard', icon: 'home' },
  { to: '/rooms', label: 'Rooms and beds', icon: 'rooms' },
  { to: '/rent', label: 'Rent', icon: 'rent' },
  { to: '/verify', label: 'Payments to verify', icon: 'wallet' },
  { to: '/tenants', label: 'Tenants', icon: 'tenants' },
  { to: '/requests', label: 'Requests', icon: 'message' },
  { to: '/megaphone', label: 'Megaphone', icon: 'bell', ownerOnly: true },
  { to: '/activity', label: 'Activity', icon: 'activity', ownerOnly: true },
  { to: '/bills', label: 'Bills', icon: 'bill' },
  { to: '/meters', label: 'Meter reading', icon: 'bolt' },
  { to: '/expenses', label: 'Expenses', icon: 'wallet', ownerOnly: true },
  { to: '/reports', label: 'Reports', icon: 'reports' },
  { to: '/whatsapp', label: 'WhatsApp', icon: 'message', ownerOnly: true },
  { to: '/integrations', label: 'Integrations', icon: 'plug', ownerOnly: true },
  { to: '/team', label: 'Team', icon: 'users', ownerOnly: true },
  { to: '/account', label: 'Account', icon: 'user' },
];

function UserCard() {
  const { user, logout, linked } = useAuth();
  const { canInstall, promptInstall } = useInstall();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);

  const name = user && user.name ? user.name : 'Account';
  const role = user && user.role ? user.role : '';

  return (
    <div className="side-user" ref={ref}>
      {open ? (
        <div className="user-menu" role="menu" aria-label="Account">
          <button
            type="button"
            role="menuitem"
            className="user-menu-item"
            onClick={() => {
              setOpen(false);
              navigate('/account');
            }}
          >
            <Icon name="user" size={18} />
            Account
          </button>
          {linked && linked.tenant ? (
            <a role="menuitem" className="user-menu-item linked" href={TENANT_LOGIN_URL} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}>
              <Icon name="external" size={18} />
              Open My Tenant View {'\u2197'}
            </a>
          ) : null}
          {canInstall ? (
            <button
              type="button"
              role="menuitem"
              className="user-menu-item"
              onClick={() => {
                setOpen(false);
                promptInstall();
              }}
            >
              <Icon name="download" size={18} />
              Install app
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className="user-menu-item"
            onClick={() => {
              logout();
              navigate('/login', { replace: true });
            }}
          >
            <Icon name="logout" size={18} />
            Log out
          </button>
        </div>
      ) : null}
      <button
        type="button"
        className="user-card"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account menu for ${name}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="user-avatar" aria-hidden="true">{initials(name)}</span>
        <span className="user-text">
          <span className="user-name ellipsis">{name}</span>
          <span className="user-role ellipsis">{role}</span>
        </span>
        <span className="user-chev" aria-hidden="true"><Icon name="chevronDown" size={16} /></span>
      </button>
    </div>
  );
}

export default function SideNav() {
  const { terms } = useSelectedProperty();
  const { user } = useAuth();
  const owner = user && user.role === 'owner';
  const waiting = usePendingCount();
  const bills = useBillCount();
  const requests = useRequestCount();
  return (
    <nav className="side-nav" aria-label="Main">
      <div className="side-brand">
        <span className="side-logo" aria-hidden="true">
          <img src={`${import.meta.env.BASE_URL}crawlup-logo.png`} alt="" />
        </span>
        <span className="side-brand-text">
          <span className="side-brand-name">CrawlUP</span>
          <span className="side-brand-sub">Rental manager</span>
        </span>
      </div>
      <ul className="side-links">
        {ITEMS.filter((base) => owner || !base.ownerOnly).map((base) => {
          const item = base.to === '/rooms' ? { ...base, label: terms.nav } : base;
          return (
          <li key={item.to}>
            <NavLink
              to={item.to}
              aria-label={item.to === '/verify' && waiting > 0 ? `${item.label}, ${waiting} waiting` : item.to === '/bills' && bills > 0 ? `${item.label}, ${bills} to review` : item.label}
              data-tip={item.label}
              className={({ isActive }) => `side-link${isActive ? ' active' : ''}`}
            >
              <Icon name={item.icon} size={22} />
              <span className="side-label">{item.label}</span>
              {item.to === '/verify' && waiting > 0 ? <span className="count-badge" aria-hidden="true">{waiting > 99 ? '99+' : waiting}</span> : null}
              {item.to === '/bills' && bills > 0 ? <span className="count-badge" aria-hidden="true">{bills > 99 ? '99+' : bills}</span> : null}
              {item.to === '/requests' && requests > 0 ? <span className="count-badge" aria-hidden="true">{requests > 99 ? '99+' : requests}</span> : null}
            </NavLink>
          </li>
          );
        })}
        {owner ? (
          <li>
            <NavLink
              to="/properties/new"
              aria-label="Add property"
              data-tip="Add property"
              className={({ isActive }) => `side-link add-property${isActive ? ' active' : ''}`}
            >
              <Icon name="plus" size={22} />
              <span className="side-label">Add property</span>
            </NavLink>
          </li>
        ) : null}
      </ul>
      <UserCard />
    </nav>
  );
}
