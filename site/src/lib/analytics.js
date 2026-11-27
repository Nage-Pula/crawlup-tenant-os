// A small, typed wrapper over window.dataLayer. Each event has one function with a fixed set of fields, so a typo cannot ship.
// Events are only queued in dataLayer. Nothing is sent anywhere unless VITE_GTM_ID or VITE_GA4_ID is set, and Consent Mode v2 keeps
// analytics storage denied until the visitor accepts (see the inline snippet added by vite.config.js and ConsentBanner.jsx).

/** @typedef {'rental_os' | 'school_os' | 'custom_software'} ProductInterest */
/** @typedef {'monthly' | 'annual'} BillingCycle */

function push(event, params) {
  try {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event, ...params });
  } catch { /* analytics must never break the page */ }
}

/** @param {string} button_name @param {string} location @param {string} destination */
export const ctaClick = (button_name, location, destination) => push('cta_click', { button_name, location, destination });

/** @param {ProductInterest} product_interest */
export const demoRequestSubmit = (product_interest) => push('demo_request_submit', { product_interest });

/** @param {string} plan_name @param {BillingCycle} billing_cycle */
export const pricingPlanSelect = (plan_name, billing_cycle) => push('pricing_plan_select', { plan_name, billing_cycle });

/** @param {string} location */
export const whatsappContactClick = (location) => push('whatsapp_contact_click', { location });

/** @param {string} location */
export const phoneCallClick = (location) => push('phone_call_click', { location });

/** @param {number} unit_count @param {number} estimated_savings */
export const calculatorInteract = (unit_count, estimated_savings) => push('calculator_interact', { unit_count, estimated_savings });

export const analyticsConfigured = Boolean(import.meta.env.VITE_GTM_ID || import.meta.env.VITE_GA4_ID);

/** Called by the consent banner. Only analytics storage is ever granted: this site runs no ads. */
export function setConsent(granted) {
  try {
    window.dataLayer = window.dataLayer || [];
    function gtag() { window.dataLayer.push(arguments); } // eslint-disable-line prefer-rest-params
    gtag('consent', 'update', { analytics_storage: granted ? 'granted' : 'denied' });
    window.localStorage.setItem('crawlup_consent', granted ? 'granted' : 'denied');
  } catch { /* storage can be blocked: the choice then lasts for this visit only */ }
}

export function savedConsent() {
  try { return window.localStorage.getItem('crawlup_consent'); } catch { return null; }
}
