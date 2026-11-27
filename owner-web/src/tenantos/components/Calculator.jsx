import { useEffect, useRef, useState } from 'react';
import { animate, useReducedMotion } from 'framer-motion';
import { PLANS } from '../config.js';
import { calculatorInteract } from '../lib/analytics.js';

const fmt = (n) => Math.round(n).toLocaleString('en-IN');
const GATEWAY_RATE = 0.02;
const OLD_APP_MONTHLY = 1500;
const planFor = (units) => PLANS.find((p) => units <= p.upTo) || PLANS[PLANS.length - 1];

// A number that counts up to its new value. With reduced motion it simply jumps.
function useCount(target) {
  const reduce = useReducedMotion();
  const [v, setV] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    if (reduce) { setV(target); from.current = target; return undefined; }
    const c = animate(from.current, target, { duration: 0.5, ease: 'easeOut', onUpdate: (x) => { from.current = x; setV(x); } });
    return () => c.stop();
  }, [target, reduce]);
  return v;
}

export default function Calculator() {
  const [units, setUnits] = useState(60);
  const [rent, setRent] = useState(8000);
  const touched = useRef(false);
  const plan = planFor(units);
  const collected = units * rent;
  const old = collected * GATEWAY_RATE + OLD_APP_MONTHLY;
  const ours = plan.monthly;
  const saving = Math.max(0, old - ours);
  const shownSaving = useCount(saving);
  const shownYear = useCount(saving * 12);

  // One analytics event a moment after the visitor stops moving a slider, never one per pixel and never on page load.
  useEffect(() => {
    if (!touched.current) return undefined;
    const t = window.setTimeout(() => calculatorInteract(units, Math.round(saving)), 700);
    return () => window.clearTimeout(t);
  }, [units, rent, saving]);

  return (
    <section className="section light mesh-bg reveal" id="savings" aria-labelledby="savings-h">
      <div className="wrap">
        <p className="eyebrow dark">Savings calculator</p>
        <h2 id="savings-h">See what a payment gateway would cost you</h2>
        <p className="sub">Move the sliders to match your property. This is an illustration, not a guarantee.</p>
        <div className="calc">
          <div className="calc-in glass-light">
            <label htmlFor="c-units">Units you manage <strong>{units}</strong></label>
            <input id="c-units" type="range" min="10" max="500" step="1" value={units} onChange={(e) => { touched.current = true; setUnits(Number(e.target.value)); }} />
            <label htmlFor="c-rent">Average rent per unit, a month <strong>Rs {fmt(rent)}</strong></label>
            <input id="c-rent" type="range" min="1000" max="60000" step="500" value={rent} onChange={(e) => { touched.current = true; setRent(Number(e.target.value)); }} />
            <p className="muted-d small">Rent collected each month: Rs {fmt(collected)}</p>
          </div>
          <div className="calc-out-card" role="status" aria-live="polite" style={{ boxShadow: '0 24px 60px rgba(79, 70, 229, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.08)' }}>
            <div className="calc-cols">
              <div><p className="calc-lbl">Traditional app</p><p className="calc-num">Rs {fmt(old)}</p><p className="muted-d small">2 percent gateway fee plus Rs 1,500 a month</p></div>
              <div><p className="calc-lbl">CrawlUP {plan.name}</p><p className="calc-num">Rs {fmt(ours)}</p><p className="muted-d small">0 gateway fee, plan fits {units} units</p></div>
            </div>
            <p className="calc-save">You could keep about <strong>Rs {fmt(shownSaving)}</strong> a month, <strong>Rs {fmt(shownYear)}</strong> a year.</p>
          </div>
        </div>
        <p className="fine">Assumptions: all rent is collected through a gateway that charges 2 percent, and a traditional rent app costs Rs 1,500 a month. Real fees vary. The CrawlUP figure is the plan that fits your units (Starter up to 10, Pro up to 100, Enterprise above). Paid billing is not switched on yet.</p>
      </div>
    </section>
  );
}
