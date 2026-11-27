import { Link } from '../lib/router.jsx';

export default function NotFoundPage() {
  return (
    <section className="section" aria-labelledby="nf-h">
      <div className="wrap narrow">
        <h1 id="nf-h" className="plain-h1">Page not found</h1>
        <p className="sub">There is no page at this address. <Link to="/">Go to the home page</Link> or <Link to="/contact">contact us</Link>.</p>
      </div>
    </section>
  );
}
