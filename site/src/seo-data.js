// Plain ES module with no browser or Vite specifics, so the build scripts (sitemap, per route head) and the React app share one source.
// No PAN, bank detail or government id is placed in any schema. Only the public registrations are used.

export const SITE = 'https://crawlup.in';
export const APP = 'https://tenant.crawlup.in';
export const OG_IMAGE = `${SITE}/og-share.png`;
export const SITE_NAME = 'CrawlUP IT Services';

// path is canonical: lowercase, no trailing slash. title 50 to 60 characters, description 150 to 160.
export const ROUTES = [
  { path: '/', crumb: 'Home', priority: '1.0', changefreq: 'weekly',
    title: 'CrawlUP IT Services | Rental OS and Custom Software',
    description: 'Zero commission, WhatsApp first Rental OS for PGs, apartments and commercial properties in India, plus custom SaaS and web software from CrawlUP IT Services.' },
  { path: '/tenant-os', crumb: 'Tenant OS', priority: '0.9', changefreq: 'weekly',
    title: 'Tenant OS: Rent Management Software for PGs and Shops',
    description: 'CrawlUP Tenant OS runs PG, hostel, apartment and commercial rent with zero gateway UPI, self hosted OCR and WhatsApp reminders. Plans from Rs 0 a month.' },
  { path: '/school-os', crumb: 'School OS', priority: '0.5', changefreq: 'monthly',
    title: 'School OS by CrawlUP IT Services | Join the Waitlist',
    description: 'School OS is an upcoming CrawlUP product and is not available yet. Join the waitlist and we will write to you when there is something real to show you.' },
  { path: '/portfolio', crumb: 'Client Portfolio', priority: '0.8', changefreq: 'monthly',
    title: 'Client Portfolio | Custom Web and Ecommerce by CrawlUP',
    description: 'Live sites built by CrawlUP IT Services: cold chain ecommerce in Canada, a Qatar trade portal and food and export businesses in India. Open each one today.' },
  { path: '/contact', crumb: 'Contact', priority: '0.8', changefreq: 'monthly',
    title: 'Contact CrawlUP IT Services | Guntur and Hyderabad',
    description: 'Call, WhatsApp or write to CrawlUP IT Services. Registered office in Guntur, operational hub in Hyderabad. Book a live Rental OS demo or start a project.' },
  { path: '/privacy-policy', crumb: 'Privacy Policy', priority: '0.5', changefreq: 'yearly',
    title: 'Privacy Policy | DPDP Act 2023 | CrawlUP IT Services',
    description: 'How CrawlUP IT Services collects, uses and protects personal data under the DPDP Act 2023, including WhatsApp messaging, OCR and how to reach our privacy team.' },
  { path: '/terms', crumb: 'Terms of Service', priority: '0.5', changefreq: 'yearly',
    title: 'Terms of Service | CrawlUP IT Services and Rental OS',
    description: 'The terms for using CrawlUP Rental OS and this website: direct UPI payments, assistive OCR, plans, acceptable use, liability and Hyderabad governing law.' },
  { path: '/refund-policy', crumb: 'Refund Policy', priority: '0.5', changefreq: 'yearly',
    title: 'Refund and Cancellation Policy | CrawlUP IT Services',
    description: 'How to cancel a CrawlUP Rental OS subscription and how duplicate charges are refunded within 5 to 7 business days. Billing questions go to billing@crawlup.in.' },
  { path: '/dpa', crumb: 'Data Processing Agreement', priority: '0.5', changefreq: 'yearly',
    title: 'Data Processing Agreement | CrawlUP Rental OS (DPA)',
    description: 'The data processing terms for Rental OS: the property owner is the data fiduciary and CrawlUP IT Services is the data processor under the DPDP Act 2023.' },
  { path: '/acceptable-use', crumb: 'Acceptable Use Policy', priority: '0.5', changefreq: 'yearly',
    title: 'Acceptable Use Policy | CrawlUP IT Services Rental OS',
    description: 'Rules for using Rental OS and WhatsApp messaging: no spam, opt in only, and compliance with the Meta WhatsApp Business messaging policy and Indian law.' },
  { path: '/security', crumb: 'Security', priority: '0.5', changefreq: 'monthly',
    title: 'Security and Compliance | CrawlUP Rental OS Platform',
    description: 'How Rental OS protects your data: non guessable public ids, tenant isolation, role based access, an audit log and self hosted OCR. Built for AWS, launching soon' },
  { path: '/grievance', crumb: 'Grievance Redressal', priority: '0.5', changefreq: 'yearly',
    title: 'Grievance Redressal Officer | CrawlUP IT Services India',
    description: 'Contact the Grievance Officer of CrawlUP IT Services under the IT Rules 2021. Complaints sent to grievance@crawlup.in are acknowledged within 48 hours.' },
];

export const routeFor = (path) => ROUTES.find((r) => r.path === path);

export const FAQ = [
  { q: 'How does zero gateway UPI rent collection work?',
    a: 'Tenants pay your own UPI id or QR directly and share the UTR or a screenshot. Rental OS reads the screenshot with its own OCR and fills the amount and the 12 digit UTR. You check the bank credit, then approve with one click. CrawlUP never holds the money and charges no payment gateway fee.' },
  { q: 'Can Rental OS send WhatsApp rent reminders?',
    a: 'Yes. Reminders, UPI pay links and PDF receipts are shared on WhatsApp through the Meta WhatsApp Cloud API, to tenants who have agreed to receive them. Tenants do not need to install an app.' },
  { q: 'Is Rental OS different for a PG and for an apartment?',
    a: 'Yes. A PG is managed at bed level, with rooms and sharing types. An apartment is managed per flat, such as 2BHK. A unit is a bed, or a whole flat, shop or office, and you can run all of them under one account.' },
  { q: 'How is tenant data kept safe under the DPDP Act 2023?',
    a: 'The property owner is the data fiduciary and CrawlUP is the data processor. OCR keeps only the last 4 characters of an ID number. Records use non guessable public ids, each account is isolated, access is role based and changes are written to an audit log. The app is built for AWS and is launching soon, it is not live on AWS yet.' },
  { q: 'What does Rental OS cost?',
    a: 'Starter is Rs 0 a month for up to 10 units. Pro is Rs 299 a month for up to 100 units. Enterprise is Rs 799 a month with no fixed unit limit. Annual billing saves 20 percent. Paid billing is not switched on yet.' },
];

const ADDR = (a) => ({ '@type': 'PostalAddress', streetAddress: a.street, addressLocality: a.locality, addressRegion: a.region, postalCode: a.postal, addressCountry: 'IN' });
const GUNTUR = { street: 'Door No 6-5-93, Ramasetha Complex, Block A, Arundelpet Lane 5/4', locality: 'Guntur', region: 'Andhra Pradesh', postal: '522002' };
const HYD = { street: 'Door No 1-61/1/1284/B, Road No 7, Near TDP Office, Siddiq Nagar, Gachibowli', locality: 'Hyderabad', region: 'Telangana', postal: '500032' };

const ORG = {
  '@type': 'Organization', '@id': `${SITE}/#org`, name: SITE_NAME, url: SITE, logo: `${SITE}/crawlup-logo.png`,
  email: 'support@crawlup.in', telephone: '+91-8985917989',
  founder: { '@type': 'Person', name: 'Pula Rama Krishna' },
  address: [ADDR(GUNTUR), ADDR(HYD)],
  identifier: [
    { '@type': 'PropertyValue', name: 'Udyam Registration Number', value: 'UDYAM-AP-04-0129464' },
    { '@type': 'PropertyValue', name: 'AP Labour establishment LIN', value: 'AP-07-58-003-04268645' },
  ],
  contactPoint: [{ '@type': 'ContactPoint', contactType: 'customer support', telephone: '+91-8985917989', email: 'support@crawlup.in', areaServed: 'IN', availableLanguage: ['en', 'te', 'hi'] }],
};
const LOCAL = [
  { '@type': 'LocalBusiness', '@id': `${SITE}/#guntur`, name: `${SITE_NAME}, Guntur registered office`, url: SITE, telephone: '+91-8985917989', email: 'support@crawlup.in', address: ADDR(GUNTUR), parentOrganization: { '@id': `${SITE}/#org` } },
  { '@type': 'LocalBusiness', '@id': `${SITE}/#hyderabad`, name: `${SITE_NAME}, Hyderabad operational hub`, url: SITE, telephone: '+91-8985917989', email: 'support@crawlup.in', address: ADDR(HYD), parentOrganization: { '@id': `${SITE}/#org` } },
];
const SOFTWARE = {
  '@type': 'SoftwareApplication', name: 'CrawlUP Tenant OS', url: `${APP}/`, applicationCategory: 'BusinessApplication',
  operatingSystem: 'Web, Android (PWA), iOS (PWA)', publisher: { '@id': `${SITE}/#org` },
  description: 'Zero commission, WhatsApp first rent management for PGs, hostels, apartments and commercial properties in India.',
  offers: [['Starter', 0, 'Up to 10 units'], ['Pro', 299, 'Up to 100 units'], ['Enterprise', 799, 'Unlimited units']].map(([name, price, d]) => ({ '@type': 'Offer', name, description: d, price: String(price), priceCurrency: 'INR' })),
};
const FAQ_LD = { '@type': 'FAQPage', mainEntity: FAQ.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) };
const crumbs = (path) => {
  const r = routeFor(path);
  return { '@type': 'BreadcrumbList', itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` },
    { '@type': 'ListItem', position: 2, name: r.crumb, item: `${SITE}${path}` },
  ] };
};

// JSON-LD blocks for a path. Unknown paths get none.
export function schemaFor(path) {
  if (path === '/') return [ORG, ...LOCAL, SOFTWARE, FAQ_LD];
  if (path === '/tenant-os' || path === '/rental-os') return [SOFTWARE, FAQ_LD, crumbs(path === '/rental-os' ? '/tenant-os' : path)];
  if (path === '/contact') return [...LOCAL, crumbs(path)];
  if (routeFor(path)) return [crumbs(path)];
  return [];
}

export const jsonLdString = (path) => schemaFor(path).map((b) => JSON.stringify({ '@context': 'https://schema.org', ...b }));
