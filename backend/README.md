# rental-saas backend

Express REST API serving the rental-saas platform.

## Rule: single database, API only

All three clients (host app, tenant app, marketplace web) talk to this API.
No client connects to MySQL directly. DB credentials live only in `.env`.

## Setup

```
cp .env.example .env
# Set DB_PASSWORD to your MySQL root password
npm install
npm run migrate   # Creates the database and tables. Safe to run multiple times.
npm run seed      # Inserts demo rows. Safe to run multiple times.
npm run dev       # Starts server on PORT (default 4000) with nodemon
```

## Scripts

| Script | What it does |
|--------|-------------|
| `npm run dev` | Start with nodemon (auto-reload) |
| `npm start` | Start for production |
| `npm run migrate` | Apply pending SQL migrations |
| `npm run seed` | Run all seed files (idempotent) |
