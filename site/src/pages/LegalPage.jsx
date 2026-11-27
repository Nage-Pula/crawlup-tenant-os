import { Printer, ShieldCheck } from 'lucide-react';
import { CORP, mail } from '../config.js';
import { LEGAL } from '../legalContent.js';
import { Address } from '../components/Contact.jsx';
import { Link } from '../lib/router.jsx';

// The exact entity facts, printed on every legal page.
function Entity() {
  return (
    <section className="entity" aria-labelledby="entity-h">
      <h2 id="entity-h">Entity details</h2>
      <dl className="kv wide">
        <div><dt>Legal entity</dt><dd>{CORP.name}, {CORP.kind.toLowerCase()}</dd></div>
        <div><dt>Proprietor and authorised representative</dt><dd>{CORP.proprietor}</dd></div>
        <div><dt>Udyam Registration Number</dt><dd>{CORP.udyam} ({CORP.udyamNote})</dd></div>
        <div><dt>{CORP.linNote}</dt><dd>{CORP.lin}</dd></div>
        <div><dt>Grievance Officer</dt><dd>{CORP.proprietor}, <a href={`mailto:${mail('grievance')}`}>{mail('grievance')}</a>, acknowledged within {CORP.grievanceAck}</dd></div>
        <div><dt>Phone</dt><dd><a href={`tel:${CORP.phoneSupport.tel}`}>{CORP.phoneSupport.label}</a> (support and WhatsApp)</dd></div>
        <div><dt>Governing law</dt><dd>{CORP.governingLaw}</dd></div>
      </dl>
      <div className="addr-row"><Address a={CORP.guntur} /><Address a={CORP.hyderabad} /></div>
    </section>
  );
}

export default function LegalPage({ path }) {
  const doc = LEGAL[path];
  return (
    <section className="section legal">
      <div className="wrap legal-grid">
        <nav className="toc" aria-label="On this page">
          <p className="toc-h">On this page</p>
          <ol>
            {doc.sections.map((s) => <li key={s.id}><a href={`#${s.id}`}>{s.h}</a></li>)}
            <li><a href="#entity-h">Entity details</a></li>
          </ol>
        </nav>
        <article className="legal-body">
          <h1>{doc.title}</h1>
          <p className="legal-meta">
            <span>Effective Date: November 2026</span>
            <span className="verified"><ShieldCheck size={16} aria-hidden="true" /> Legal and Compliance Verified</span>
            <button type="button" className="link-btn no-print" onClick={() => window.print()}><Printer size={15} aria-hidden="true" /> Print this page</button>
          </p>
          <p className="legal-lead">{doc.lead}</p>
          {doc.sections.map((s) => (
            <section key={s.id} id={s.id} aria-labelledby={`${s.id}-h`}>
              <h2 id={`${s.id}-h`}>{s.h}</h2>
              {s.p.map((t) => <p key={t.slice(0, 30)}>{t}</p>)}
              {s.ul ? <ul>{s.ul.map((t) => <li key={t.slice(0, 30)}>{t}</li>)}</ul> : null}
            </section>
          ))}
          <Entity />
          <p className="legal-end no-print"><Link to="/">Back to the home page</Link></p>
        </article>
      </div>
    </section>
  );
}
