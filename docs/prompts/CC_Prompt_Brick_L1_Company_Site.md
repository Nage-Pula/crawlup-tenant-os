# CC Prompt: Brick L1, CrawlUP IT Services company site, interactive and corporate (STANDALONE SITE, small backend lead route)

Public site for crawlup.in, separate from owner-web. Builds a new site folder plus one public lead endpoint. Standing rules as before (no em or en dashes, no git, Node 22, no secrets, honest content only, accessible, responsive 320 to 1440, fast, clean SEO and Open Graph). Check for unused MCP servers first.

Honesty rules: A. the hero widget is a labelled simulation with fake sample data, never the live API. B. portfolio links are only the real shipped sites headstartfoods.com, futureglobalexim.trade, vijayagodavarifoods.com, futureindiaexim.com; no invented clients, logos or testimonials. C. no fake numbers; only Udyam registered MSME, Hyderabad, support@crawlup.in. D. Privacy and Terms are placeholders, lawyer review pending (DPDP Act 2023).

Stack: site/ as a standalone Vite and React app building to static files, framer-motion and lucide-react, app brand tokens. Design: dark obsidian hero into light glass sections, architectural grid, indigo, emerald and cyan accents, transform and opacity motion only, off under prefers-reduced-motion.

Sections: sticky frosted mega nav with Products, Solutions, Portfolio, Company, Launch Rental OS and Book a demo; hero with staggered headline and an Interactive demo widget (PG, Apartment, Commercial, WhatsApp reminder, Pending to Verified paid UTR); Rental OS bento with cursor spotlight (multi property, zero gateway UPI, self hosted OCR, WhatsApp first tenants, audit trail and IST proration); pricing switcher (Starter 0, Pro 199, Enterprise 499, annual saves 20 percent, unit slider); portfolio cards with live preview and links; demo drawer wired to the lead endpoint with a honeypot and consent, no tracking; corporate footer.

Backend: POST /api/v1/public/leads (no login), name, email, optional phone, message, service, honeypot, consent; strict per IP rate limit; leads table; optional email only if SMTP is set; no PII in logs; registry entry as public.

Tests and report: site build passes; reduced motion, keyboard use, widget never calls the API, no fake counters; lead endpoint validation, honeypot, rate limit, stored row, nothing logged; existing tests green. Report build result, sections, how reduced motion and mobile were checked, MCP check, files and dependencies, placeholders, open questions. Stop.
