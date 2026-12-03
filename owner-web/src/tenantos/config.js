// All the content that can change, in one place. Prices and plan limits match the Rental OS app. Nothing here is a made up number.
// Public corporate facts only. No PAN, no bank details and no government id numbers other than the public registrations below.

// This landing now lives inside the owner app, so app links are relative to the app's own base path ('' on tenant.crawlup.in).
export const APP_URL = import.meta.env.BASE_URL.replace(/\/+$/, '');
// Tenant Login is always the same domain page /login-tenant (for example https://tenant.crawlup.in/login-tenant), never another subdomain.
// That page sends the renter on to the renter app: VITE_TENANT_APP_URL when it is set at build time (local development), else the renter app
// served on this same domain under /my/ (see docs/DEPLOY_TENANT_WEB.md).
export const TENANT_LOGIN_URL = `${APP_URL}/login-tenant`;
const TENANT_APP = (import.meta.env.VITE_TENANT_APP_URL || '').trim().replace(/\/+$/, '');
export const TENANT_APP_ENTRY = TENANT_APP ? `${TENANT_APP}/` : `${APP_URL}/my/`;
export const SITE_URL = 'https://crawlup.in';

export const CORP = {
  name: 'CrawlUP IT Services',
  kind: 'Proprietary MSME IT enterprise',
  proprietor: 'Pula Rama Krishna',
  udyam: 'UDYAM-AP-04-0129464',
  udyamNote: 'Incorporated 13 August 2025, micro enterprise, services',
  lin: 'AP-07-58-003-04268645',
  linNote: 'Andhra Pradesh Labour establishment LIN',
  phoneSupport: { label: '+91 8985917989', tel: '+918985917989', wa: '918985917989' },
  guntur: { title: 'Registered office, Guntur', lines: ['Door No 6-5-93, Ramasetha Complex, Block A,', 'Arundelpet Lane 5/4, Guntur,', 'Andhra Pradesh 522002, India'], locality: 'Guntur', region: 'Andhra Pradesh', postal: '522002', street: 'Door No 6-5-93, Ramasetha Complex, Block A, Arundelpet Lane 5/4' },
  hyderabad: { title: 'Operational hub, Hyderabad', lines: ['Door No 1-61/1/1284/B, Road No 7, Near TDP Office,', 'Siddiq Nagar, Gachibowli, Hyderabad,', 'Telangana 500032, India'], locality: 'Hyderabad', region: 'Telangana', postal: '500032', street: 'Door No 1-61/1/1284/B, Road No 7, Near TDP Office, Siddiq Nagar, Gachibowli' },
  governingLaw: 'Hyderabad, Telangana, India',
  grievanceAck: '48 hours',
};

export const EMAIL = 'support@crawlup.in';
export const mail = (name) => `${name}@crawlup.in`;
// These mailboxes must exist, or mail sent to them bounces. security@ is the tenth: the /security page names it.
export const MAILBOXES = ['support', 'contact', 'sales', 'founder', 'billing', 'legal', 'privacy', 'grievance', 'admin', 'security'];
export const WA_LINK = `https://wa.me/${CORP.phoneSupport.wa}?text=${encodeURIComponent('Hello CrawlUP, I would like to know more about Rental OS.')}`;

export const NAV = [
  { key: 'products', label: 'Products', items: [
    { title: 'Tenant OS', text: 'The flagship: zero commission, WhatsApp first rent operations.', to: '/tenant-os' },
    { title: 'Growth Engine', text: 'Custom web, SaaS and ecommerce, built to your brief.', to: '/portfolio' },
    { title: 'School OS', text: 'Coming later. Join the waitlist.', to: '/school-os' },
  ] },
  { key: 'solutions', label: 'Property Solutions', items: [
    { title: 'PGs and hostels', text: 'Beds, sharing types, deposits and monthly rent.', to: '/tenant-os#pg' },
    { title: 'Residential apartments', text: 'Flats, BHK types, families and yearly rent changes.', to: '/tenant-os#apartments' },
    { title: 'Commercial complexes and shops', text: 'Shops and offices, GST, per sq ft or fixed rent.', to: '/tenant-os#commercial' },
    { title: 'Mixed use and co-working', text: 'Several property types under one account.', to: '/tenant-os#mixed' },
  ] },
  { key: 'portfolio', label: 'Client Portfolio', to: '/portfolio' },
  { key: 'security', label: 'Security and Compliance', to: '/security' },
  { key: 'contact', label: 'Contact', to: '/contact' },
];

export const LEGAL_LINKS = [
  { to: '/privacy-policy', label: 'Privacy Policy' },
  { to: '/terms', label: 'Terms of Service' },
  { to: '/refund-policy', label: 'Refund Policy' },
  { to: '/dpa', label: 'Data Processing Agreement' },
  { to: '/acceptable-use', label: 'Acceptable Use Policy' },
  { to: '/security', label: 'Security' },
  { to: '/grievance', label: 'Grievance Redressal' },
];

export const FEATURES = [
  { key: 'multi', title: 'Multi property switcher', text: 'Every property, building and floor in one account, with a single view across all of them.' },
  { key: 'upi', title: 'Zero gateway UPI', text: 'Rent goes straight to your UPI. Tenants send the UTR, you verify with one tap. No payment gateway fees.' },
  { key: 'ocr', title: 'Self hosted OCR', text: 'Read a payment screenshot, a bill or an ID and fill the form. You always confirm before anything is saved.' },
  { key: 'wa', title: 'WhatsApp first tenants', text: 'Share pay links, receipts and reminders on WhatsApp. Tenants do not need to install an app.' },
  { key: 'audit', title: 'Audit trail and IST proration', text: 'Every money change is logged. Part month rent is worked out on Indian calendar days.' },
  { key: 'utilities', title: 'Utilities & EB meter billing', text: 'Record electricity and water meter readings per room or flat and split utility charges automatically.' },
];

// Engineering facts. The app is built for AWS but is not running on AWS yet, so the card says so.
export const TECH = [
  { key: 'aws', title: 'Built for AWS cloud', badge: 'Launching soon', text: 'Designed to run on AWS. It is not live on AWS yet, and we will say so here the day it is.' },
  { key: 'idor', title: 'Non guessable public ids', text: 'Every record is addressed by a random public_id, never a counter. Guessing a link does not reach another account.' },
  { key: 'paddle', title: 'Self hosted PaddleOCR', text: 'Payment screenshots are read by a Python PaddleOCR service we run ourselves, not sent to a third party OCR vendor.' },
  { key: 'meta', title: 'Meta WhatsApp Cloud API', text: 'Reminders, receipts and pay links go out through the official WhatsApp Cloud API, to tenants who have agreed to receive them.' },
  { key: 'pwa', title: 'Offline ready PWA', text: 'Install it on Android or iOS from the browser. Recent screens stay readable when the signal drops.' },
  { key: 'rbac', title: 'Role-based staff access', text: 'Add managers or caretakers with scoped property permissions while keeping owner-only approvals protected.' },
];

// Unit limits match the app: Free 10, Pro 100, Enterprise no fixed limit. A unit is a bed, or a whole flat, shop or office.
export const PLANS = [
  {
    key: 'starter',
    name: 'Starter',
    monthly: 0,
    upTo: 10,
    text: 'Up to 10 units',
    points: [
      'Bed, flat & shop directory',
      'Direct-to-bank UPI + UTR',
      'WhatsApp payment reminders',
      'Instant PDF rent receipts',
    ],
  },
  {
    key: 'pro',
    name: 'Pro',
    monthly: 299,
    upTo: 100,
    popular: true,
    text: 'Up to 100 units',
    points: [
      'Everything in Starter',
      'Self-hosted AI OCR (UTR & KYC)',
      'IST day-based rent proration',
      'Utility & EB meter billing',
      'Multi-property switcher',
    ],
  },
  {
    key: 'enterprise',
    name: 'Enterprise',
    monthly: 799,
    upTo: Infinity,
    text: 'Unlimited units',
    points: [
      'Everything in Pro',
      'Unlimited units & buildings',
      'Role-based staff permissions',
      'Immutable financial audit log',
      'Priority WhatsApp onboarding',
    ],
  },
];
export const ANNUAL_DISCOUNT = 0.2;

// Real shipped sites, as confirmed by the owner. Nothing else is listed.
export const PORTFOLIO = [
  { name: 'Headstart Foods', url: 'https://headstartfoods.com', place: 'Canada', what: 'Cold chain import and ecommerce', tech: ['Ecommerce', 'Import and cold chain'] },
  { name: 'Future Global Exim', url: 'https://futureglobalexim.trade', place: 'Qatar', what: 'Trade portal', tech: ['Trade portal', 'B2B'] },
  { name: 'Vijaya Godavari Foods', url: 'https://vijayagodavarifoods.com', place: 'India', what: 'D2C food brand store', tech: ['D2C', 'Ecommerce'] },
  { name: 'Future India Exim', url: 'https://futureindiaexim.com', place: 'India', what: 'Export business site', tech: ['Export', 'Corporate site'] },
];

// key is what the leads endpoint accepts (rental_saas, custom, ecommerce, other). product is the analytics name.
export const SERVICES = [
  { key: 'rental_saas', label: 'Tenant OS', product: 'tenant_os' },
  { key: 'custom', label: 'Custom software', product: 'custom_software' },
  { key: 'ecommerce', label: 'Ecommerce', product: 'custom_software' },
];
