// Text of the seven legal pages. Each statement here was checked against what the app and this site actually do (see the report for the few
// terms that are commitments chosen by the owner). Paragraphs are plain strings. A section may also carry a list.
// No PAN, bank or government id is named anywhere. Only the public registrations in config.js appear, and LegalPage adds them to every page.

const S = (id, h, p, ul) => ({ id, h, p, ul });

export const LEGAL = {
  '/privacy-policy': {
    title: 'Privacy Policy',
    lead: 'How CrawlUP IT Services handles personal data under the Digital Personal Data Protection Act, 2023 (DPDP Act), for visitors to this website and for people who use CrawlUP Rental OS.',
    sections: [
      S('who', 'Who we are', [
        'CrawlUP IT Services is a proprietary MSME IT enterprise run by Pula Rama Krishna. We run this website and the Rental OS software at tenant.crawlup.in.',
        'We act in two roles. For people who write to us through this website, and for property owners who open an account, we decide why the data is used. For tenant and property records that an owner enters into Rental OS, the owner is the data fiduciary and we are the data processor. The Data Processing Agreement explains that second role.',
      ]),
      S('collect', 'Data we collect', [
        'We collect only what each part of the service needs.',
      ], [
        'Website contact and demo forms: your name, email, optional phone number, your message, the service you are interested in, and your consent. We do not store your IP address with your message.',
        'Owner and team accounts: name, phone number, email and sign in details of the owner and of team members the owner invites.',
        'Records an owner enters: tenant names and contact details, tenancies, rent, deposits, bills, payment references such as the UPI UTR, and files the owner chooses to upload.',
        'OCR: when a document or payment screenshot is read, only the last 4 characters of any ID number are kept. The full number is masked before anything is stored or logged.',
      ]),
      S('why', 'Why we use it', [
        'We use personal data to reply to you, to provide and secure Rental OS, to send rent reminders, pay links and receipts on an owner\'s behalf, to keep an audit log of money and tenancy changes, and to meet legal duties. We rely on your consent, and on the other lawful uses the DPDP Act allows. You can withdraw consent at any time by writing to privacy@crawlup.in.',
      ]),
      S('whatsapp', 'WhatsApp and Meta', [
        'Rental OS sends reminders, UPI pay links and receipts through the Meta WhatsApp Cloud API. When it does, Meta processes the recipient\'s phone number and the message under its own terms and privacy policy.',
        'Owners must have the tenant\'s agreement before messaging them. A tenant who does not want messages should tell the owner, or write to us and we will pass the request on. See the Acceptable Use Policy.',
      ]),
      S('storage', 'Where data is stored', [
        'Rental OS is built for AWS and is launching soon. It is not running on AWS yet. When it is, data will be stored on AWS, and we will update this page with the region. Payment screenshots and documents are read by an OCR service we run ourselves, so they are not sent to a third party OCR vendor.',
      ]),
      S('share', 'Who we share it with', [
        'We do not sell personal data. We share it only with the providers needed to run the service, which are AWS for hosting once live and Meta for WhatsApp messages, and when the law or a court requires it.',
      ]),
      S('keep', 'How long we keep it', [
        'We keep data while an account is active, and afterwards only for as long as the law requires or a dispute needs it. Owners can ask us to erase an account and its records. Records that the law requires us to keep are kept until that period ends.',
      ]),
      S('rights', 'Your rights', [
        'Under the DPDP Act you can ask to see the data we hold about you, to correct it, to have it erased, to withdraw consent, and to nominate someone to act for you if you cannot. Write to privacy@crawlup.in. If we do not resolve your request, contact our Grievance Officer (see the Grievance page) or the Data Protection Board of India.',
      ]),
      S('children', 'Children', [
        'This website is not meant for children. Rental OS is for property owners. An owner who records a tenant under 18 years of age is responsible for having a parent or guardian\'s consent, as the DPDP Act requires.',
      ]),
      S('cookies', 'Cookies', [
        'This website sets no cookies of its own. If analytics is switched on, it uses analytics cookies only after you click Accept in the banner, and it never uses advertising cookies. Your choice is kept in your browser\'s local storage. You can change it by clearing site data.',
      ]),
      S('security', 'Security', [
        'We protect data with the controls described on the Security page. No system is perfectly safe, and we will not claim that ours is.',
      ]),
      S('changes', 'Changes and contact', [
        'If we change this policy we will change the effective date above. Questions about privacy go to privacy@crawlup.in.',
      ]),
    ],
  },

  '/terms': {
    title: 'Terms of Service',
    lead: 'The terms that apply when you use this website or CrawlUP Rental OS. By creating an account or using the service you accept them.',
    sections: [
      S('who', 'Who we are', [
        'These terms are between you and CrawlUP IT Services, a proprietary MSME IT enterprise, whose proprietor and authorised representative is Pula Rama Krishna.',
      ]),
      S('service', 'What Rental OS is', [
        'Rental OS is a software tool that helps property owners manage tenants, rent, deposits, bills and receipts. CrawlUP is not a bank, a payment gateway, a payment aggregator or a lender, and it does not hold, collect or transfer your money.',
      ]),
      S('upi', 'Direct UPI payments', [
        'Tenants pay the owner directly, to the owner\'s own UPI id or QR code. Rental OS only records the payment details that a tenant shares. The payment itself is between the tenant, the owner and their banks, and CrawlUP is not a party to it. We are not responsible for a payment that is delayed, reversed, disputed or sent to the wrong account.',
      ]),
      S('ocr', 'OCR is an aid, not proof', [
        'Rental OS can read a payment screenshot and fill in the amount and the UTR. Reading is assistive and can be wrong. The owner must check that the money has been credited in the owner\'s own bank account before approving a payment. Approving a payment is the owner\'s decision.',
      ]),
      S('accounts', 'Accounts and team members', [
        'You are responsible for your account, for keeping your sign in details private, and for what team members you invite do under their roles. Tell us at once if you think your account has been misused.',
      ]),
      S('plans', 'Plans and billing', [
        'Starter is Rs 0 a month for up to 10 units. Pro is Rs 199 a month for up to 100 units. Enterprise is Rs 499 a month with no fixed unit limit. A unit is a bed, or a whole flat, shop or office. Annual billing saves 20 percent. Paid billing is not switched on yet: today the app applies the unit limits only. When billing starts, the Refund Policy applies.',
      ]),
      S('data', 'Your data', [
        'You own the records you enter. You allow us to process them only to provide Rental OS to you, as the Data Processing Agreement describes. You promise that you have the right to enter them and, where needed, the consent of the people they are about.',
      ]),
      S('use', 'Acceptable use', [
        'You must follow the Acceptable Use Policy, including the rules on WhatsApp messaging.',
      ]),
      S('availability', 'Availability', [
        'We work to keep Rental OS running, but we do not promise it will always be available or free of errors. Rental OS is built for AWS and is launching soon. We may change or stop a feature, and will give notice of a change that affects your records.',
      ]),
      S('liability', 'Limits on our liability', [
        'To the extent the law allows, we are not liable for indirect or consequential loss, or for loss of rent, profit or goodwill. Our total liability for any claim is limited to the fees you paid us for Rental OS in the 12 months before the claim. Nothing here limits a liability that the law does not allow us to limit.',
      ]),
      S('end', 'Ending your use', [
        'You may stop using Rental OS at any time. We may suspend or end an account that breaks these terms or the Acceptable Use Policy, or that puts others at risk. You can ask for your data to be returned or erased, as the Data Processing Agreement describes.',
      ]),
      S('law', 'Governing law', [
        'These terms are governed by the laws of India. The courts at Hyderabad, Telangana have jurisdiction over any dispute about them.',
      ]),
      S('contact', 'Contact', [
        'Questions about these terms go to legal@crawlup.in.',
      ]),
    ],
  },

  '/refund-policy': {
    title: 'Refund and Cancellation Policy',
    lead: 'How to cancel a Rental OS subscription, and how we refund a charge made in error.',
    sections: [
      S('scope', 'What this covers', [
        'This policy covers fees that you pay to CrawlUP for Rental OS. It does not cover rent. Rent is paid by tenants directly to owners by UPI, and CrawlUP is not a party to it, so we cannot refund or reverse a rent payment.',
      ]),
      S('free', 'The free plan', [
        'Starter is free for up to 10 units. There is nothing to cancel and nothing to refund.',
      ]),
      S('billing', 'Paid billing', [
        'Paid billing is not switched on yet. This policy applies from the day it is.',
      ]),
      S('cancel', 'Cancelling', [
        'You can cancel a paid plan at any time by writing to billing@crawlup.in. Your plan then stays active until the end of the period you have paid for, and it does not renew.',
      ]),
      S('refunds', 'Refunds', [
        'If you are charged twice for the same period, or charged an amount that is not what you agreed to, we will refund the extra amount to the original payment method within 5 to 7 business days of confirming the error. We do not refund the unused part of a period you have already paid for, except where the law requires it.',
      ]),
      S('ask', 'How to ask', [
        'Write to billing@crawlup.in with the email on your account, the date and amount of the charge and the payment reference. We will reply and tell you what we found.',
      ]),
    ],
  },

  '/dpa': {
    title: 'Data Processing Agreement',
    lead: 'The terms on which CrawlUP processes personal data for a property owner who uses Rental OS, under the DPDP Act 2023.',
    sections: [
      S('roles', 'Roles', [
        'The property owner (you) is the data fiduciary for the personal data of tenants and others that you enter into Rental OS. CrawlUP IT Services is the data processor and acts on your behalf. This agreement forms part of the Terms of Service.',
      ]),
      S('instructions', 'Processing on your instructions', [
        'We process that data only to provide Rental OS to you: to store records, to read documents and payment screenshots with OCR, to send reminders and receipts that you choose to send, and to keep an audit log. We do not use it for our own purposes, and we do not sell it.',
      ]),
      S('your', 'Your responsibilities', [
        'You are responsible for having a lawful basis and the consent that the DPDP Act requires for the data you enter, for giving tenants the notices they are owed, for the accuracy of your records, and for parental or guardian consent where a tenant is under 18. You must also have a tenant\'s agreement before sending them WhatsApp messages.',
      ]),
      S('confidential', 'Confidentiality', [
        'People at CrawlUP who can reach your data are bound to keep it confidential and may use it only to run and support the service.',
      ]),
      S('sub', 'Sub-processors', [
        'We use these sub-processors to deliver Rental OS.',
      ], [
        'Amazon Web Services, for hosting once Rental OS is live on AWS. It is not live there yet.',
        'Meta Platforms, for delivering WhatsApp messages through the WhatsApp Cloud API.',
        'OCR is run on a service operated by CrawlUP and is not a third party sub-processor.',
      ]),
      S('security', 'Security', [
        'We apply the controls described on the Security page. These include tenant isolation, role based access, non guessable public ids, an audit log, and storing only the last 4 characters of an ID number read by OCR.',
      ]),
      S('rights', 'Help with requests', [
        'If a person asks you to access, correct or erase their data, we will give you the help the service allows. If a person writes to us directly, we will send the request to you.',
      ]),
      S('breach', 'Personal data breach', [
        'If we learn of a personal data breach that affects your data, we will tell you without undue delay, and give you the facts you need to meet your own duties under the law.',
      ]),
      S('end', 'When the service ends', [
        'When you end your account, we will return or erase your data on your request, except where the law requires us to keep a record.',
      ]),
      S('audit', 'Information and audit', [
        'On reasonable request we will give you the information needed to show that we follow this agreement. Write to privacy@crawlup.in.',
      ]),
      S('law', 'Governing law', [
        'This agreement is governed by the laws of India, and the courts at Hyderabad, Telangana have jurisdiction.',
      ]),
    ],
  },

  '/acceptable-use': {
    title: 'Acceptable Use Policy',
    lead: 'The rules for using Rental OS, including WhatsApp messaging. They protect tenants, other customers and the service.',
    sections: [
      S('spam', 'No spam', [
        'Do not use Rental OS to send unsolicited or bulk messages, advertising, or anything that is not about a tenancy you manage. Rent reminders, pay links, receipts and maintenance updates to your own tenants are the intended use.',
      ]),
      S('optin', 'Opt in only', [
        'Message only people who have agreed to hear from you on WhatsApp. Stop messaging a person who asks you to stop. Keep a record of how you got their agreement.',
      ]),
      S('meta', 'Meta messaging policy', [
        'WhatsApp messages are sent through the Meta WhatsApp Cloud API. You must follow the WhatsApp Business Messaging Policy and the WhatsApp Business Terms. If Meta limits or blocks a number, that is outside our control.',
      ]),
      S('lawful', 'Lawful use', [
        'Do not use Rental OS for anything unlawful, deceptive or harmful. Do not use it to collect money on behalf of others, to move money for someone else, or as a payment service. Do not record more personal data about a person than you need.',
      ]),
      S('systems', 'Protecting the service', [
        'Do not try to reach another customer\'s data, probe or attack the service, scrape it, copy it, reverse engineer it, upload malware, or overload it.',
      ]),
      S('team', 'Your team', [
        'You are responsible for how the people you invite use your account.',
      ]),
      S('enforce', 'What we may do', [
        'If this policy is broken we may remove content, suspend messaging, or suspend or end an account. Where we can, we will tell you why first.',
      ]),
      S('report', 'Reporting abuse', [
        'To report misuse of Rental OS, write to legal@crawlup.in.',
      ]),
    ],
  },

  '/security': {
    title: 'Security and Compliance',
    lead: 'What we do to protect your data, and what we have not done yet. We say only what is true today.',
    sections: [
      S('status', 'Where Rental OS runs', [
        'Rental OS is built for AWS cloud and is launching soon. It is not running on AWS yet, and we will update this page when it is. We do not hold ISO 27001, SOC 2 or any other security certification, and we do not publish uptime figures.',
      ]),
      S('ids', 'Non guessable public ids', [
        'Records are addressed by random public_id values, never by a counter. Changing a number in a link does not reach another person\'s record. This protects against insecure direct object reference (IDOR) attacks.',
      ]),
      S('tenant', 'Multi tenant isolation', [
        'Each owner\'s data is kept apart from every other owner\'s. Requests are scoped to the signed in account, so one account cannot read another\'s records.',
      ]),
      S('rbac', 'Role based access', [
        'Team members see and do only what their role allows. Owners decide who gets which role.',
      ]),
      S('audit', 'Audit log', [
        'Changes to money and tenancies are written to an append only activity log that records who did what and when. Entries cannot be edited or deleted.',
      ]),
      S('tls', 'Encryption in transit', [
        'The app is designed to be served over HTTPS (TLS), and the API sends standard security headers.',
      ]),
      S('ocr', 'Self hosted OCR and ID masking', [
        'Payment screenshots and documents are read by a PaddleOCR service that we run ourselves, not by a third party. Whatever the OCR returns, only the last 4 characters of an ID number are kept. The full number is masked before it is stored or logged.',
      ]),
      S('money', 'We never hold your money', [
        'Rent goes from the tenant to your own UPI. Rental OS stores no card details and has no payment gateway.',
      ]),
      S('report', 'Reporting a vulnerability', [
        'If you find a security problem, write to security@crawlup.in with the details. Please do not access other people\'s data or disrupt the service while testing. We will acknowledge your report and keep you informed.',
      ]),
    ],
  },

  '/grievance': {
    title: 'Grievance Redressal',
    lead: 'How to complain about the service, your data or content, under the Information Technology (Intermediary Guidelines and Digital Media Ethics Code) Rules, 2021.',
    sections: [
      S('officer', 'Grievance Officer', [
        'Name: Pula Rama Krishna, Grievance Officer, CrawlUP IT Services.',
        'Email: grievance@crawlup.in.',
        'Phone: +91 8985917989 (support and WhatsApp).',
      ]),
      S('ack', 'What to expect', [
        'We acknowledge every grievance within 48 hours of receiving it, and then look into it and reply in writing.',
      ]),
      S('how', 'How to complain', [
        'Write to grievance@crawlup.in, or post to either address below. Please include your name, a way to reach you, what happened, and any links or screenshots that help. Please do not send full ID numbers, bank details or passwords.',
      ]),
      S('about', 'What you can raise', [
        'Anything about Rental OS or this website: how your personal data is used, a request to access, correct or erase it, content that breaks the Acceptable Use Policy, or a service complaint. For a data complaint you may also go to the Data Protection Board of India once the complaint has been made to us.',
      ]),
      S('addr', 'Addresses', [
        'Registered office, Guntur: Door No 6-5-93, Ramasetha Complex, Block A, Arundelpet Lane 5/4, Guntur, Andhra Pradesh 522002, India.',
        'Operational hub, Hyderabad: Door No 1-61/1/1284/B, Road No 7, Near TDP Office, Siddiq Nagar, Gachibowli, Hyderabad, Telangana 500032, India.',
      ]),
    ],
  },
};
