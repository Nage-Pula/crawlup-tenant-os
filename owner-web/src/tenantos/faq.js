// Copied from site/src/seo-data.js (the questions on the landing). Keep the two in step.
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
