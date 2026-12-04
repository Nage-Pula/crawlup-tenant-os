import { useCallback, useRef, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../state/AuthContext.jsx';
import { useTenancy } from '../state/useTenancy.jsx';
import { useInstall } from '../lib/install.js';
import { useDismiss } from '../lib/useDismiss.js';
import { initials } from '../lib/initials.js';
import Icon from './Icon.jsx';
import ChipRow from './ChipRow.jsx';
import Chip from './Chip.jsx';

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
  const { user, logout } = useAuth();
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
          {canInstall ? <button type="button" role="menuitem" className="user-menu-item" onClick={() => { setOpen(false); promptInstall(); }}><Icon name="download" size={18} />Install app</button> : null}
          <button type="button" role="menuitem" className="user-menu-item" onClick={() => { logout(); navigate('/', { replace: true }); }}><Icon name="logout" size={18} />Log out</button>
        </div>
      ) : null}
      <button type="button" className="user-card" aria-haspopup="menu" aria-expanded={open} aria-label={`Account menu for ${name}`} onClick={() => setOpen((v) => !v)}>
        <span className="user-avatar" aria-hidden="true">{initials(name)}</span>
        <span className="user-text"><span className="user-name ellipsis">{name}</span><span className="user-role ellipsis">renter</span></span>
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
        <span className="side-brand-text"><span className="side-brand-name">CrawlUP</span><span className="side-brand-sub">For renters</span></span>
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

// Several tenancies (rare): a simple selector at the top of every screen. One tenancy: nothing is shown.
export function TenancyPicker() {
  const { list, selected, choose } = useTenancy();
  if (list.length < 2) return null;
  return (
    <ChipRow role="group" aria-label="Your stays">
      {list.map((x) => (
        <Chip key={x.public_id} active={selected && selected.public_id === x.public_id} onClick={() => choose(x.public_id)}>
          {x.unit.label}{x.status === 'ended' ? ' (ended)' : ''}
        </Chip>
      ))}
    </ChipRow>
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
          </header>
          <TenancyPicker />
          {children}
        </main>
      </div>
      <BottomNav />
    </div>
  );
}
