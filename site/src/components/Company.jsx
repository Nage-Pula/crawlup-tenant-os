import { CORP, EMAIL } from '../config.js';

export default function Company() {
  return (
    <section className="section" id="company" aria-labelledby="company-h">
      <div className="wrap narrow">
        <p className="eyebrow dark">Company</p>
        <h2 id="company-h">What CrawlUP IT Services builds</h2>
        <p className="sub">
          {CORP.name} is a {CORP.kind.toLowerCase()}, registered under Udyam ({CORP.udyam}). We design and engineer multi-tenant SaaS products, led by Tenant OS, alongside self-hosted AI document OCR, WhatsApp business automation, and custom web and e-commerce platforms for growing enterprises. Reach us at <a href={`mailto:${EMAIL}`}>{EMAIL}</a>.
        </p>
      </div>
    </section>
  );
}
