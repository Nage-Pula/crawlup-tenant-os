import CrawlupLogo from './CrawlupLogo.jsx';
import '../styles/role-login.css';

// The split screen sign in used by the Tenant and the Platform logins (Host Login keeps its own screen). Props: theme ('tenant' | 'platform'),
// back { href, label }, badge (gold pill under the logo), title, subtitle, pills [{ tone, title, text }], label (aria label of the card), footer, children (the card).
// tenant-web/src/components/RoleLoginShell.jsx is a copy of this file: change both.
export default function RoleLoginShell({ theme, back = null, badge = null, title, subtitle, pills = [], label, footer = null, children, logoVariant = 'tenant', after = null }) {
  return (
    <div className={`rl rl-${theme}`}>
      <header className="rl-hero">
        <div className="rl-hero-inner">
          {back ? <a href={back.href} className="rl-back">{'←'} {back.label}</a> : null}
          <div className="rl-brand">
            <span className="rl-logo"><CrawlupLogo variant={logoVariant} height={38} /></span>
            {badge ? <span className="rl-badge">{badge}</span> : null}
          </div>
          <h2 className="rl-title">{title}</h2>
          <p className="rl-sub">{subtitle}</p>
          <ul className="rl-pills" aria-label="Highlights">
            {pills.map((p) => (
              <li className="rl-pill" key={p.title}>
                <span className={`rl-dot ${p.tone}`} aria-hidden="true" />
                <span><strong>{p.title}</strong> {'•'} {p.text}</span>
              </li>
            ))}
          </ul>
        </div>
      </header>
      <main className="rl-main">
        <section className="rl-card" aria-label={label}>{children}</section>
        {footer}
        <div className="rl-float-room" aria-hidden="true" />
      </main>
      {after}
    </div>
  );
}
