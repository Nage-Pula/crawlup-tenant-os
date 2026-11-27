# rental-saas

Multi-tenant PG (paying guest) and rental property management SaaS.

## Architecture rule

A single MySQL database backs all tenants. The three client apps (host app,
tenant app, and marketplace web) connect ONLY through the REST API served by
the backend. No client ever connects to MySQL directly. DB credentials live
only in `backend/.env`.

## Backend quick start

```
cd backend
cp .env.example .env
# Edit .env: set DB_PASSWORD to your local MySQL root password
npm install
npm run migrate
npm run seed
npm run dev
```

The API listens on port 4000 by default.

## Folder overview

```
backend/    Express REST API (Node.js, mysql2)
database/   SQL migrations and seeds
mobile/     Flutter host and tenant apps (Bricks 9 to 13)
web/        Next.js marketplace (Brick 15)
docs/       Brick prompt files and API contract
scripts/    Utility shell scripts
```
# crawlup-tenant-os
