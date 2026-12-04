import Icon from './Icon.jsx';
import DeskTools from './DeskTools.jsx';
import PropertySwitcher from './PropertySwitcher.jsx';
import OmniSearch from './OmniSearch.jsx';
import NotificationBell from './NotificationBell.jsx';

// phone: show the property switcher under the title on a phone. Main screens show it, sub screens with a Back button do not.
export default function PageHeader({ eyebrow, title, onBack, actions, tools = true, phoneSwitcher = !onBack }) {
  return (
    <>
      <header className={`topbar${onBack ? ' with-back' : ''}`}>
        {onBack ? (
          <button type="button" className="icon-btn" aria-label="Back" onClick={onBack}>
            <Icon name="chevronLeft" />
          </button>
        ) : null}
        <div className="titles">
          {eyebrow ? <span className="eyebrow ellipsis" title={typeof eyebrow === 'string' ? eyebrow : undefined}>{eyebrow}</span> : null}
          <h1>{title}</h1>
        </div>
        {actions}
        {tools ? <DeskTools /> : null}
      </header>
      {phoneSwitcher ? (
        <div className="phone-switcher mobile-only">
          <PropertySwitcher />
          <OmniSearch compact />
          <NotificationBell />
        </div>
      ) : null}
    </>
  );
}
