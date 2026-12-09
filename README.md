# 🏭 WMS Pro — Warehouse Management System

> A logistics-first warehouse management platform for agricultural and freight operations. This repository supports booking, pricing, billing, invoicing, and inventory workflows for warehouse teams.

## What’s included

- Next.js App Router frontend with reusable UI components.
- MongoDB native driver backend for transactions, invoices, warehouses, and commodities.
- Role-based auth using NextAuth.
- Invoice preview and PDF generation.
- Additional charge management and invoice adjustment support.
- Commodity rate master with seasonal pricing windows.

## Quick Start

### Prerequisites
- Node.js 18+
- MongoDB Atlas cluster or local MongoDB instance

### Install dependencies

```bash
npm install
```

### Environment variables

Create a `.env.local` file at the repository root:

```env
MONGODB_URL=mongodb+srv://<username>:<password>@cluster0.xxx.mongodb.net/wms_db?retryWrites=true&w=majority
# MONGODB_URI is also accepted as an alias in the app
NEXTAUTH_URL=http://localhost:3000
NEXTAUTH_SECRET=<secure-random-value>
NODE_ENV=development
```

For production, copy `.env.production.example` to `.env.production` and fill in the real values.

### Run locally

```bash
npm run dev
```

Open `http://localhost:3000` in your browser.

### Run on the local network with HTTPS

Install [mkcert](https://github.com/FiloSottile/mkcert) on the server and generate a
certificate for the server's LAN IP (replace `192.168.1.70` if it changes):

```powershell
mkcert -install
New-Item -ItemType Directory -Force certificates
mkcert -cert-file .\certificates\lan.pem -key-file .\certificates\lan-key.pem 192.168.1.70 localhost 127.0.0.1
```

Then start the development server:

```bash
npm run dev:lan
```

Open `https://192.168.1.70:3000`. The generated certificate is trusted on the server
computer. Other devices must also trust the mkcert root CA (`rootCA.pem`); do not copy
`rootCA-key.pem` to other devices. Avoid bypassing certificate warnings. The local
certificate and key are ignored by Git and must be generated on each server. For
production, use a trusted certificate and a reverse proxy or hosting provider.

## Main features

- Cargo booking capture for inward and outward warehouse flows.
- Commodity rate management and valid date range pricing.
- Automated invoice creation and adjustment support.
- Payment allocation and outstanding balance tracking.
- Dashboard analytics for bookings, revenue, and inventory.

## Project structure

- `app/` — Next.js application routes, pages, and API endpoints.
- `app/actions/` — server-side action handlers for booking, invoice, and report workflows.
- `lib/` — shared utilities, MongoDB connection helpers, and validation logic.
- `components/` — reusable UI components.
- `public/` — static assets.
- `package.json` — scripts and dependencies.

## Useful commands

```bash
npm run dev
npm run build
npm run start
npm run lint
npm test
```

## Notes

- The repo is engineered for warehouse invoice workflows, including additional charge persistence and invoice preview caching.
- Ensure the `MONGODB_URI` and `NEXTAUTH_SECRET` values are configured before starting the app.

## Cold Inward offline Drafts

- Offline PWA use requires the production build (`npm run build` then `npm run start:lan`); `npm run dev` includes development-only HMR chunks that are not guaranteed to be available after disconnecting.
- Each device stores unsent Drafts in IndexedDB with a UUID idempotency key and device ID. Authenticated sync runs on app start, reconnect, window focus, and every 20 seconds; failed writes use exponential backoff and can be retried from the Inward table.
- Each device must sign in while online once to cache its authorization and permitted warehouse/reference data. Offline storage upgrades preserve existing records; if another app tab blocks an upgrade, close the other Bharatgodam tabs and reload. The browser must allow site data for this HTTPS origin.
- MongoDB is the shared source of truth. Draft updates use `revision`/`version` compare-and-set checks. The dashboard refreshes on focus, reconnect, and polling; no socket service is required.
- Editing a synchronized Inward or Outward Draft opens the corresponding online transaction form with its saved payload. Draft changes use revision checks; posting remains a separate explicit action through the existing transaction validation.
- Offline Inward supports the same Scan Stack QR and Manual Entry modes as the online form. The selected mode and raw QR text for each scanned stack are stored in the Draft payload, so sync and resume retain the entry mode and stack details; QR parsing and warehouse/location validation are shared by both forms.
- Inward Lot conflicts are detected by the server among non-deleted Draft lines. The default scope is account + warehouse + transaction year + client. Set `COLD_INWARD_DRAFT_CONFLICT_SCOPE` to `warehouse`, `warehouse-season`, or `warehouse-season-client` (default) to change the scope.
- Resolve a conflict by merging compatible client/commodity lines, assigning suffixes, or changing one Lot No. Resolutions are transactional; offline choices remain queued until the server can revalidate them. A Draft cannot be posted while its Lot No. conflict is open.
- Before deploying the posted Lot No. unique index, inspect and resolve any existing duplicate scopes, then run `node .\\scripts\\migrate-cold-inward-lot-uniqueness.js`. The migration stops before creating the index if duplicates are found.

## License

MIT © 2026
