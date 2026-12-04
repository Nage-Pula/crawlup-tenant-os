import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../state/AuthContext.jsx';
import { useInstall } from '../lib/install.js';
import { useSelectedProperty } from '../state/useSelectedProperty.js';
import { usePendingCount } from '../state/usePendingCount.js';
import { useBillCount } from '../state/useBillCount.js';
import Icon from './Icon.jsx';

const ITEMS = [
  { to: '/home', label: 'Home', icon: 'home' },
  { to: '/rooms', label: 'Rooms', icon: 'rooms' },
  { to: '/rent', label: 'Rent', icon: 'rent' },
  { to: '/activity', label: 'Activity', icon: 'activity' },
];

const STAFF_ITEM = { to: '/tenants', label: 'Tenants', icon: 'tenants' };
const MORE_PATHS = ['/tenants', '/reports', '/verify', '/requests', '/megaphone', '/whatsapp', '/onboarding-forms', '/bills', '/meters', '/integrations', '/team', '/account'];

function MoreSheet({ onClose, waiting, bills }) {
  const { logout, user } = useAuth();
  const owner = user && user.role === 'owner';
  const { canInstall, promptInstall } = useInstall();
  const navigate = useNavigate();
  const closeRef = useRef(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="sheet-backdrop mobile-only" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="More" onClick={(e) => e.stopPropagation()}>
        <div className="row between">
          <h2 style={{ fontSize: 18 }}>More</h2>
          <button type="button" className="icon-btn" aria-label="Close" ref={closeRef} onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
        <Link to="/verify" className="sheet-item" onClick={onClose}>
          <span className="row" style={{ gap: 10 }}>
            <Icon name="wallet" size={20} />Payments to verify
            {waiting > 0 ? <span className="count-badge inline" aria-label={`${waiting} waiting`}>{waiting > 99 ? '99+' : waiting}</span> : null}
          </span>
          <Icon name="chevronRight" size={18} />
        </Link>
        <Link to="/requests" className="sheet-item" onClick={onClose}>
          <span className="row" style={{ gap: 10 }}><Icon name="message" size={20} />Requests</span>
          <Icon name="chevronRight" size={18} />
        </Link>
        {owner ? (
          <Link to="/megaphone" className="sheet-item" onClick={onClose}>
            <span className="row" style={{ gap: 10 }}><Icon name="bell" size={20} />Building megaphone</span>
            <Icon name="chevronRight" size={18} />
          </Link>
        ) : null}
        <Link to="/bills" className="sheet-item" onClick={onClose}>
          <span className="row" style={{ gap: 10 }}>
            <Icon name="bill" size={20} />Bills
            {bills > 0 ? <span className="count-badge inline" aria-label={`${bills} to review`}>{bills > 99 ? '99+' : bills}</span> : null}
          </span>
          <Icon name="chevronRight" size={18} />
        </Link>
        <Link to="/meters" className="sheet-item" onClick={onClose}>
          <span className="row" style={{ gap: 10 }}><Icon name="bolt" size={20} />Meter reading</span>
          <Icon name="chevronRight" size={18} />
        </Link>
        <Link to="/tenants" className="sheet-item" onClick={onClose}>
          <span className="row" style={{ gap: 10 }}><Icon name="tenants" size={20} />Tenants</span>
          <Icon name="chevronRight" size={18} />
        </Link>
        {owner ? (
          <Link to="/expenses" className="sheet-item" onClick={onClose}>
            <span className="row" style={{ gap: 10 }}><Icon name="wallet" size={20} />Expenses and profit</span>
            <Icon name="chevronRight" size={18} />
          </Link>
        ) : null}
        <Link to="/reports" className="sheet-item" onClick={onClose}>
          <span className="row" style={{ gap: 10 }}><Icon name="reports" size={20} />Reports</span>
          <Icon name="chevronRight" size={18} />
        </Link>
        {owner ? (
          <Link to="/whatsapp" className="sheet-item" onClick={onClose}>
            <span className="row" style={{ gap: 10 }}><Icon name="message" size={20} />WhatsApp</span>
            <Icon name="chevronRight" size={18} />
          </Link>
        ) : null}
        {owner ? (
          <Link to="/integrations" className="sheet-item" onClick={onClose}>
            <span className="row" style={{ gap: 10 }}><Icon name="plug" size={20} />Integrations</span>
            <Icon name="chevronRight" size={18} />
          </Link>
        ) : null}
        {owner ? (
          <Link to="/team" className="sheet-item" onClick={onClose}>
            <span className="row" style={{ gap: 10 }}><Icon name="users" size={20} />Team</span>
            <Icon name="chevronRight" size={18} />
          </Link>
        ) : null}
        <Link to="/account" className="sheet-item" onClick={onClose}>
          <span className="row" style={{ gap: 10 }}><Icon name="user" size={20} />Account</span>
          <Icon name="chevronRight" size={18} />
        </Link>
        {owner ? (
          <Link to="/properties/new" state={{ from: 'more' }} className="sheet-item" onClick={onClose}>
            <span className="row" style={{ gap: 10 }}><Icon name="plus" size={20} />Add property</span>
            <Icon name="chevronRight" size={18} />
          </Link>
        ) : null}
        {canInstall ? (
          <button
            type="button"
            className="sheet-item"
            onClick={() => {
              onClose();
              promptInstall();
            }}
          >
            <span className="row" style={{ gap: 10 }}><Icon name="download" size={20} />Install app</span>
          </button>
        ) : null}
        <button
          type="button"
          className="sheet-item"
          onClick={() => {
            onClose();
            logout();
            navigate('/login', { replace: true });
          }}
        >
          <span className="row" style={{ gap: 10 }}><Icon name="logout" size={20} />Log out</span>
        </button>
      </div>
    </div>
  );
}

export default function BottomNav() {
  const { terms } = useSelectedProperty();
  const { user } = useAuth();
  const waiting = usePendingCount();
  const bills = useBillCount();
  // Activity is for the owner only, so staff get Tenants in its place.
  const items = user && user.role === 'owner' ? ITEMS : ITEMS.map((i) => (i.to === '/activity' ? STAFF_ITEM : i));
  const [moreOpen, setMoreOpen] = useState(false);
  const { pathname } = useLocation();
  const moreActive = MORE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  return (
    <>
    <div className="bottom-nav-wrap">
      <nav className="bottom-nav" aria-label="Main">
        {items.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end
            className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
          >
            <Icon name={item.icon} size={22} />
            <span>{item.to === '/rooms' ? terms.navShort : item.label}</span>
          </NavLink>
        ))}
        <button
          type="button"
          className={`nav-item${moreActive ? ' active' : ''}`}
          aria-haspopup="dialog"
          aria-current={moreActive ? 'page' : undefined}
          aria-label={waiting > 0 ? `More, ${waiting} payments to verify` : bills > 0 ? `More, ${bills} bills to review` : undefined}
          onClick={() => setMoreOpen(true)}
        >
          <span className="nav-icon-wrap">
            <Icon name="more" size={22} />
            {waiting > 0 || bills > 0 ? <span className="count-dot" aria-hidden="true" /> : null}
          </span>
          <span>More</span>
        </button>
      </nav>
    </div>
    {moreOpen ? <MoreSheet onClose={() => setMoreOpen(false)} waiting={waiting} bills={bills} /> : null}
    </>
  );
}
