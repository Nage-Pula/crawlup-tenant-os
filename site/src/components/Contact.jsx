import { Mail, MapPin, Phone } from 'lucide-react';
import { CORP, WA_LINK, mail } from '../config.js';
import { ctaClick, phoneCallClick, whatsappContactClick } from '../lib/analytics.js';
import LeadForm from './LeadForm.jsx';
import WhatsAppIcon from './WhatsAppIcon.jsx';

const MAILS = [['support', 'Product help and bugs'], ['sales', 'Plans, demos and quotes'], ['contact', 'Anything else']];

export function Address({ a }) {
  return <address className="addr"><strong>{a.title}</strong>{a.lines.map((l) => <span key={l}>{l}</span>)}</address>;
}

// The contact hub: a homepage section (h2) and the body of /contact (h1). Every card is a real link.
export default function Contact({ page = false }) {
  const H = page ? 'h1' : 'h2';
  return (
    <section className={page ? 'section' : 'section light'} id="contact" aria-labelledby="contact-h">
      <div className="wrap">
        <p className="eyebrow dark">Contact</p>
        <H id="contact-h">Talk to a person at CrawlUP</H>
        <p className="sub">Call, message on WhatsApp or write to us. Or book a live demo with the form.</p>
        <div className="contact-grid">
          <div className="contact-cards">
            <a className="ccard" href={`tel:${CORP.phoneSupport.tel}`} onClick={() => phoneCallClick('contact')}>
              <Phone size={20} aria-hidden="true" /><span><strong>Call support</strong>{CORP.phoneSupport.label}</span>
            </a>
            <a className="ccard" href={WA_LINK} target="_blank" rel="noopener noreferrer" onClick={() => whatsappContactClick('contact')}>
              <WhatsAppIcon size={20} /><span><strong>WhatsApp</strong>{CORP.phoneSupport.label}<span className="sr-only"> (opens in a new tab)</span></span>
            </a>
            {MAILS.map(([n, d]) => (
              <a key={n} className="ccard" href={`mailto:${mail(n)}`} onClick={() => ctaClick(`${n}_email`, 'contact', `mailto:${mail(n)}`)}>
                <Mail size={20} aria-hidden="true" /><span><strong>{mail(n)}</strong>{d}</span>
              </a>
            ))}
            <div className="ccard static"><MapPin size={20} aria-hidden="true" /><Address a={CORP.guntur} /></div>
            <div className="ccard static"><MapPin size={20} aria-hidden="true" /><Address a={CORP.hyderabad} /></div>
          </div>
          <div className="contact-form">
            <h3>Book a live demo or start a project</h3>
            <LeadForm idp={page ? 'contact-page' : 'contact-home'} />
          </div>
        </div>
      </div>
    </section>
  );
}
