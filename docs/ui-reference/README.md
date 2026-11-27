# UI reference (design boards) for CrawlUP Rental OS

Each .dc.html is one design board: plain HTML with inline styles and sample data. Open in a text editor to read exact colours, spacing, radii, font sizes and copy. These are visual references for the owner-web screens, not runnable app code. Match the look, tokens and wording; do not copy the inline-style approach into React (use the app's existing CSS tokens and components).

canvas.json lists every board with its title, width and height.

## Design tokens seen in these boards
- Brand blue #1F5FD0, deep navy #0F2A6B, hero gradient navy to blue to orange, accent orange #F37021 / #FF8A3D.
- Backgrounds: app #F5F8FE, card gradient #FFFFFF to #EEF4FF, border #E1E7F2.
- Text: heading #0F2547 (Space Grotesk), body #34456B and #4A5A73 (Inter).
- Chips: Live blue #DCE9FD/#174BA6, New/green #DDF5E6/#146B3A, Soon grey #EEF1F6/#2B3F66, warning #FFF0CC/#6B3F00.
- Radii: cards 20 to 24px, pills 14px, buttons 26px. Tap targets 44px min. Mobile frame width 320px.

## Boards by area
Owner app core: Main, Rooms, Rent, Activity, Login, Otp, AddRoom, Tenant, Dash*, Desk*.
Company home (U5): LandingDesktop, LandingMobile.
Property types and wizard (T0b, U4): OwnerWizard1, OwnerWizard2, OwnerWizardDesktop, OwnerShops, OwnerAddShop, OwnerMixed, OwnerCoworking, OwnerShopsDesktop.
Smart defaults / rate card (D1): PgDefaults, PgDefaultsDesktop, AddRoomSmart, AssignSmart, RoomDetailBeds.
Utilities and bills (E1, E2, E3): UtilitySetup, MeterReading, BillFetched, BillUploadOcr, UtilitiesDesktop, BillsDesktop, TenantBillBreakup.
Scan and OCR (E2, O1): DocScan, BillUploadOcr.
Admin console (A series): AdminHub, AdminHubMobile, AdminIntegrations, AdminDeveloper, AdminWebSdk.
Tenant app (later): TenantHome, TenantPay, TenantPayments, TenantHomeShop, TenantReceipt, TenantBillBreakup.

## Which board maps to which brick
- D1 rate card: PgDefaults.dc.html (mobile), PgDefaultsDesktop.dc.html (desktop), AddRoomSmart.dc.html, AssignSmart.dc.html, RoomDetailBeds.dc.html.
- E1 utilities + bills: UtilitySetup.dc.html, UtilitiesDesktop.dc.html, BillsDesktop.dc.html, MeterReading.dc.html, TenantBillBreakup.dc.html.
- E2 OCR: BillUploadOcr.dc.html, DocScan.dc.html.
- E3 email forward: the "Forward the bill email" method in UtilitiesDesktop.dc.html and the inbox in BillsDesktop.dc.html.
- Admin and integrations and web SDK: AdminHub, AdminIntegrations, AdminDeveloper, AdminWebSdk.
