import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { PORTFOLIO } from '../config.js';
import { ctaClick } from '../lib/analytics.js';
import useReveal from '../lib/useReveal.js';

// The preview is only loaded when asked for, so four third party pages never slow the first load. Some sites refuse to be framed:
// the link out always works.
function CaseCard({ c }) {
  const [live, setLive] = useState(false);
  const host = new URL(c.url).hostname;
  return (
    <article className="case glass-light reveal">
      <div className="frame" aria-label={`Preview of ${c.name}`}>
        <div className="frame-bar" aria-hidden="true"><i /><i /><i /><span>{host}</span></div>
        {live ? (
          <iframe title={`Live preview of ${c.name}`} src={c.url} loading="lazy" referrerPolicy="no-referrer" sandbox="allow-scripts allow-same-origin" />
        ) : (
          <div className="frame-empty">
            <p>{c.what}</p>
            <button type="button" className="btn ghost-light" onClick={() => setLive(true)}>Load live preview</button>
          </div>
        )}
      </div>
      <div className="case-body">
        <h3>{c.name}</h3>
        <p className="muted-d">{c.place}. {c.what}.</p>
        <ul className="chips-s" aria-label="Kind of work">{c.tech.map((t) => <li key={t}>{t}</li>)}</ul>
        <a className="visit" href={c.url} target="_blank" rel="noopener noreferrer" onClick={() => ctaClick('visit_portfolio_site', 'portfolio', c.url)}>Visit {host}<ArrowUpRight size={16} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a>
      </div>
    </article>
  );
}

export default function Portfolio({ onProject, h1 = false }) {
  useReveal();
  const H = h1 ? 'h1' : 'h2';
  return (
    <section className="section light" id="portfolio" aria-labelledby="portfolio-h">
      <div className="wrap">
        <p className="eyebrow dark">Portfolio</p>
        <H id="portfolio-h">Shipped sites you can open today</H>
        <p className="sub">Real businesses, live on the web. Some previews may be blocked by the site itself, the link always works.</p>
        <div className="cases">{PORTFOLIO.map((c) => <CaseCard key={c.url} c={c} />)}</div>
        <p className="fine">Have a brief? <button type="button" className="link-btn" onClick={onProject}>Start a project</button>.</p>
      </div>
    </section>
  );
}
