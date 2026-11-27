import { ArrowRight, GraduationCap, Rocket, Sparkles } from 'lucide-react';
import { Link } from '../lib/router.jsx';

export default function Roadmap({ onProject }) {
  return (
    <section className="section dark-s mesh-bg" id="roadmap" aria-labelledby="roadmap-h">
      <div className="wrap">
        <p className="eyebrow">Upcoming &amp; Featured SaaS Roadmap</p>
        <h2 id="roadmap-h">What CrawlUP is shipping next</h2>
        <p className="sub-d">
          Alongside Tenant SaaS, we are building focused vertical platforms and custom enterprise software.
        </p>

        <div className="roadmap-grid">
          <article className="roadmap-card glass reveal" data-reveal-delay="0">
            <div className="roadmap-top">
              <span className="roadmap-ico" aria-hidden="true">
                <GraduationCap size={20} />
              </span>
              <span className="roadmap-pill early">Upcoming Flagship</span>
            </div>
            <h3>CrawlUP School &amp; Campus ERP</h3>
            <p>
              Unified admissions, fee ledger, attendance, and parent WhatsApp updates for schools and coaching institutes.
            </p>
            <div className="roadmap-progress" aria-label="Roadmap stage: Early access waitlist">
              <div className="roadmap-bar">
                <span className="roadmap-fill" style={{ width: '42%' }} />
              </div>
              <span className="roadmap-stage">Waitlist Open</span>
            </div>
            <Link to="/school-os" className="roadmap-link">
              Join School OS Waitlist <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </article>

          <article className="roadmap-card glass reveal" data-reveal-delay="120">
            <div className="roadmap-top">
              <span className="roadmap-ico accent" aria-hidden="true">
                <Rocket size={20} />
              </span>
              <span className="roadmap-pill live">
                <Sparkles size={12} aria-hidden="true" /> Active Practice
              </span>
            </div>
            <h3>CrawlUP Growth Engine</h3>
            <p>
              Bespoke multi-tenant SaaS, global B2B trade portals, and D2C e-commerce engineered to your exact brief.
            </p>
            <div className="roadmap-progress" aria-label="Availability: Live and accepting briefs">
              <div className="roadmap-bar">
                <span className="roadmap-fill live" style={{ width: '100%' }} />
              </div>
              <span className="roadmap-stage">Accepting Briefs</span>
            </div>
            <div className="roadmap-actions">
              <Link to="/portfolio" className="roadmap-link">
                View Shipped Work <ArrowRight size={16} aria-hidden="true" />
              </Link>
              {onProject ? (
                <button type="button" className="btn ghost-dark" onClick={() => onProject('custom')}>
                  Book Custom Project
                </button>
              ) : null}
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
