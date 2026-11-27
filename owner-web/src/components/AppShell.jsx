import BottomNav from './BottomNav.jsx';
import SideNav from './SideNav.jsx';

export default function AppShell({ nav = true, side = true, children }) {
  return (
    <div className={`app-shell${side ? ' has-side' : ''}`}>
      {side ? <a className="skip-link" href="#main">Skip to content</a> : null}
      {side ? <SideNav /> : null}
      <div className="shell-main">
        <main id="main" className={`screen${nav ? '' : ' no-nav'}`}>{children}</main>
      </div>
      {nav ? <BottomNav /> : null}
    </div>
  );
}
