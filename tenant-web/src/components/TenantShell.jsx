import { useCallback, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../state/AuthContext.jsx';
import { useTenancy } from '../state/useTenancy.jsx';
import { useInstall } from '../lib/install.js';
import { useDismiss } from '../lib/useDismiss.js';
import { initials } from '../lib/initials.js';
import { OWNER_APP_URL } from '../lib/ownerApp.js';
import Icon from './Icon.jsx';

// The renter's navigation: a left sidebar on wide screens and a bottom bar on a phone, using the same shell classes as the host app.
const ITEMS = [
  { to: '/home', label: 'Home', icon: 'home' },
  { to: '/dues', label: 'Dues', icon: 'rent' },
  { to: '/pay', label: 'Pay', icon: 'wallet' },
  { to: '/payments', label: 'Payments', icon: 'report' },
  { to: '/room', label: 'Room', icon: 'rooms' },
  { to: '/bills', label: 'Bills', icon: 'bill' },
  { to: '/requests', label: 'Requests', icon: 'message' },
  { to: '/notices', label: 'Notices', icon: 'bell' },
  { to: '/profile', label: 'Profile', icon: 'user' },
];
// Five compact tabs (they fit at 320px). Pay is the big button on Home and stays in the side nav.
const BOTTOM = ['/home', '/room', '/payments', '/requests', '/profile'];

function UserCard() {
  const { user, logout, linked } = useAuth();
  const { canInstall, promptInstall } = useInstall();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);
  const name = user && user.name ? user.name : 'Renter';
  return (
    <div className="side-user" ref={ref}>
      {open ? (
        <div className="user-menu" role="menu" aria-label="Account">
          {linked && linked.host && OWNER_APP_URL ? <a role="menuitem" className="user-menu-item linked" href={`${OWNER_APP_URL}/login-host`} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}><Icon name="external" size={18} />Open Host Console {'\u2197'}</a> : null}
          {canInstall ? <button type="button" role="menuitem" className="user-menu-item" onClick={() => { setOpen(false); promptInstall(); }}><Icon name="download" size={18} />Install app</button> : null}
          <button type="button" role="menuitem" className="user-menu-item" onClick={() => { logout(); navigate('/', { replace: true }); }}><Icon name="logout" size={18} />Log out</button>
        </div>
      ) : null}
      <button type="button" className="user-card" aria-haspopup="menu" aria-expanded={open} aria-label={`Account menu for ${name}`} onClick={() => setOpen((v) => !v)}>
        <span className="user-avatar" aria-hidden="true">{initials(name)}</span>
        <span className="user-text"><span className="user-name ellipsis">{name}</span><span className="user-role ellipsis">tenant</span></span>
        <span className="user-chev" aria-hidden="true"><Icon name="chevronDown" size={16} /></span>
      </button>
    </div>
  );
}

function SideNav() {
  return (
    <nav className="side-nav" aria-label="Main">
      <div className="side-brand">
        <span className="side-logo" aria-hidden="true"><img src={`${import.meta.env.BASE_URL}crawlup-logo.png`} alt="" /></span>
        <span className="side-brand-text"><span className="side-brand-name">CrawlUP</span><span className="side-brand-sub">For Tenants</span></span>
      </div>
      <ul className="side-links">
        {ITEMS.map((item) => (
          <li key={item.to}>
            <NavLink to={item.to} aria-label={item.label} data-tip={item.label} className={({ isActive }) => `side-link${isActive ? ' active' : ''}`}>
              <Icon name={item.icon} size={22} /><span className="side-label">{item.label}</span>
            </NavLink>
          </li>
        ))}
      </ul>
      <UserCard />
    </nav>
  );
}

function BottomNav() {
  return (
    <div className="bottom-nav-wrap">
      <nav className="bottom-nav" aria-label="Main">
        {ITEMS.filter((i) => BOTTOM.includes(i.to)).map((item) => (
          <NavLink key={item.to} to={item.to} end className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}>
            <Icon name={item.icon} size={22} /><span>{item.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

// The stay switcher in the header. It always names the stay on screen (property and room), so a renter with more than one stay never wonders which one
// they are looking at. With two or more stays it opens a list; picking one re-scopes Home, Room, Payments, Bills and Requests. "Another host" signs out
// to the sign in page: a stay with a different host is a different login.
export function TenancyPicker() {
  const { list, selected, choose } = useTenancy();
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);
  if (!selected) return null;
  const many = list.length > 1;
  const label = `${selected.property.name} \u00b7 ${selected.unit.label}`;
  return (
    <div className="stay-switch" ref={ref}>
      <button type="button" className="stay-pill" aria-haspopup={many ? 'listbox' : undefined} aria-expanded={many ? open : undefined} aria-label={many ? `Your stay: ${label}. Switch stay` : `Your stay: ${label}`}
        disabled={!many} onClick={() => setOpen((v) => !v)}>
        <Icon name="building" size={16} />
        <span className="stay-pill-text ellipsis">{label}</span>
        {many ? <Icon name="chevronDown" size={16} /> : null}
      </button>
      {open ? (
        <div className="stay-menu" role="listbox" aria-label="Your stays">
          {list.map((x) => {
            const on = x.public_id === selected.public_id;
            return (
              <button key={x.public_id} type="button" role="option" aria-selected={on} className={`stay-opt${on ? ' on' : ''}`} onClick={() => { choose(x.public_id); setOpen(false); }}>
                <span className="stay-opt-main"><span className="stay-opt-prop ellipsis">{x.property.name}</span><span className="stay-opt-unit ellipsis">{x.unit.label}{x.status === 'ended' ? ' (ended)' : ''}</span></span>
                {on ? <Icon name="check" size={16} /> : null}
              </button>
            );
          })}
          <button type="button" className="stay-opt stay-other" onClick={() => { setOpen(false); logout(); navigate('/', { replace: true }); }}>Sign in to another host</button>
        </div>
      ) : null}
    </div>
  );
}

export default function TenantShell({ title, eyebrow, children }) {
  return (
    <div className="app-shell has-side">
      <a className="skip-link" href="#main">Skip to content</a>
      <SideNav />
      <div className="shell-main">
        <main id="main" className="screen">
          <header className="topbar">
            <div className="titles">
              {eyebrow ? <span className="eyebrow ellipsis">{eyebrow}</span> : null}
              <h1>{title}</h1>
            </div>
            <TenancyPicker />
          </header>
          {children}
        </main>
      </div>
      <BottomNav />
    </div>
  );
}
