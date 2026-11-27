import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../state/AuthContext.jsx';
import Icon from '../components/Icon.jsx';

// Shown for any address the app does not know. Signed-out visitors go back to Home, signed-in people to the dashboard.
export default function NotFound() {
  const { token } = useAuth();
  const signedIn = Boolean(token);

  useEffect(() => {
    const previous = document.title;
    document.title = 'Page not found | CrawlUP';
    return () => {
      document.title = previous;
    };
  }, []);

  return (
    <div className="app-column fluid">
      <main className="notfound" id="main">
        <div className="notfound-logo" aria-hidden="true">
          <img src={`${import.meta.env.BASE_URL}crawlup-logo.png`} alt="" />
        </div>
        <p className="notfound-code num" aria-hidden="true">404</p>
        <h1>Page not found</h1>
        <p className="muted">This address does not exist or has moved. Check the link, or go back and start again.</p>
        <Link to={signedIn ? '/home' : '/'} className="btn accent">
          <Icon name={signedIn ? 'home' : 'chevronLeft'} size={20} />
          {signedIn ? 'Go to dashboard' : 'Back to home'}
        </Link>
      </main>
    </div>
  );
}
