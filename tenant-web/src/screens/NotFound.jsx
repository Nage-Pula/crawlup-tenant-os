import { Link } from 'react-router-dom';

export default function NotFound() {
  return (
    <div className="app-column"><div className="card center-block"><h2>Page not found</h2><Link className="btn" to="/home">Go home</Link></div></div>
  );
}
