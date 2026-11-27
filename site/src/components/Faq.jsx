import { FAQ } from '../seo-data.js';

// The same questions are in the FAQPage JSON-LD (seo-data.js), so what search engines read matches what visitors read.
export default function Faq() {
  return (
    <section className="section" id="faq" aria-labelledby="faq-h">
      <div className="wrap narrow">
        <p className="eyebrow dark">Questions</p>
        <h2 id="faq-h">Questions owners ask before they start</h2>
        <div className="faq">
          {FAQ.map((f) => (
            <details key={f.q}>
              <summary>{f.q}</summary>
              <p>{f.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
