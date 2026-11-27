# Stress test data (development only)

`npm run seed:stress` (in `backend/`) builds an owner named **Stress Test Owner** whose data is designed to break layouts: very long names, one very long single word, Telugu script, a 60 character name, amounts up to Rs 1,23,45,678.50 (stored as integer paise), a room with 20 beds, 13 floors on one property, and every empty state (a property with no floors, a floor with no rooms). The tenant screens still use sample data until Brick T1, so the stress tenants live in the sample data and only load in a development build when `localStorage.crawlup_stress` is `1` (the layout guard sets it).

## Safety

- It refuses to run when `NODE_ENV` is production, with no override flag. Use a development database only.
- Running it again removes the stress account (found by its fixed public id) and builds it again. Nothing else is touched.
- The phone `+910000000099` is a demo phone: the phone rules accept it only outside production.

## Run it

```
cd backend
npm run seed:stress          # creates or rebuilds the data
npm run dev:sweep            # backend with a high API rate limit, needed by the layout guard
```

## Log in as the stress owner

1. Start the backend in development with `ALLOW_DEV_OTP=true` (the normal local `.env`) and the owner-web dev server (`cd owner-web && npm run dev`).
2. Open http://localhost:5173, choose Get started, enter the phone `0000000099` and press Send OTP.
3. The screen shows a "Dev code" chip. Type that code. You land in the stress owner's account.

The seven stress properties are: a hostel with a very long name (beds only, 13 floors), a PG named with one very long word, "Stress Apartments" (flats only), "Stress Mixed Block" (beds and flats), a property with no floors, a property with an empty floor, and a Telugu named PG.

## The layout guard

`cd owner-web && npm run check:320` logs in as this owner on its own (with a cached token in `owner-web/.check-320-token`, so the one OTP per minute limit does not get in the way), visits every route and overlay at 320x568, 320x720, 375x667, 390x844 and 768x1024, and fails if anything is clipped, overlapping, too small to tap or wider than the screen. See the "Layout rules" section of `owner-web/README.md`.
