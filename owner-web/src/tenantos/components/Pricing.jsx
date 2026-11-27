import { useState } from 'react';
import { LayoutGroup, motion } from 'framer-motion';
import { Check } from 'lucide-react';
import { ANNUAL_DISCOUNT, APP_URL, PLANS } from '../config.js';
import { pricingPlanSelect } from '../lib/analytics.js';

const fmt = (n) => n.toLocaleString('en-IN');
const annualPerMonth = (monthly) => Math.round(monthly * (1 - ANNUAL_DISCOUNT));
const fitting = (units) => PLANS.find((p) => units <= p.upTo) || PLANS[PLANS.length - 1];

export default function Pricing({ onDemo, h1 = false }) {
  const H = h1 ? 'h1' : 'h2';
  const [annual, setAnnual] = useState(false);
  const [units, setUnits] = useState(24);
  const fit = fitting(units);
  return (
    <section className="section" id="pricing" aria-labelledby="pricing-h">
      <div className="wrap">
        <p className="eyebrow dark">Pricing</p>
        <H id="pricing-h">Plans that grow with your units</H>
        <p className="sub">Every plan has every feature. A plan only sets how many units you manage. A unit is a bed, or a whole flat, shop or office.</p>

        <LayoutGroup id="billing">
          <div className="seg light" role="group" aria-label="Billing period">
            {[['Monthly', false], ['Annual, save 20%', true]].map(([label, val]) => (
              <button key={label} type="button" aria-pressed={annual === val} className={annual === val ? 'on' : ''} onClick={() => setAnnual(val)}>
                {annual === val ? <motion.span layoutId="billing-pill" className="seg-pill" transition={{ type: 'spring', stiffness: 420, damping: 34 }} /> : null}
                <span className="seg-label">{label}</span>
              </button>
            ))}
          </div>
        </LayoutGroup>

        <div className="slider-card">
          <label htmlFor="units">How many units do you manage? <strong>{units}</strong></label>
          <input id="units" type="range" min="1" max="150" value={units} onChange={(e) => setUnits(Number(e.target.value))} aria-describedby="units-fit" />
          <p id="units-fit" className="muted-d" role="status">{units > 100 ? 'Over 100 units fits Enterprise.' : `${fit.name} fits ${units} ${units === 1 ? 'unit' : 'units'}.`}</p>
        </div>

        <div className="plans">
          {PLANS.map((p) => {
            const price = annual ? annualPerMonth(p.monthly) : p.monthly;
            return (
              <article key={p.key} className={`plan glass-plan${fit.key === p.key ? ' fit' : ''}`} aria-current={fit.key === p.key ? 'true' : undefined}>
                {fit.key === p.key ? <span className="plan-tag">Fits your units</span> : null}
                {p.popular ? <span className="plan-pop">Most popular</span> : null}
                <h3>{p.name}</h3>
                <p className="plan-price"><span className="rupee">Rs {fmt(price)}</span><span className="per"> per month</span></p>
                <p className="plan-units">{p.text}</p>
                {annual && p.monthly > 0 ? <p className="muted-d small">Billed yearly, Rs {fmt(price * 12)} a year</p> : <p className="muted-d small">{p.monthly === 0 ? 'Free to start' : 'Billed monthly'}</p>}
                <ul>{p.points.map((x) => <li key={x}><Check size={16} aria-hidden="true" />{x}</li>)}</ul>
                <a className={`btn ${fit.key === p.key ? 'primary' : 'ghost-light'} block`} href={`${APP_URL}/login-host`} onClick={() => pricingPlanSelect(p.name, annual ? 'annual' : 'monthly')}>Start with {p.name}</a>
              </article>
            );
          })}
        </div>
        <p className="fine">Prices are in Indian rupees. Paid billing is not switched on yet: today the app applies the unit limits only. Want help choosing? <button type="button" className="link-btn" onClick={() => onDemo('rental_saas')}>Talk to us</button>.</p>
      </div>
    </section>
  );
}
