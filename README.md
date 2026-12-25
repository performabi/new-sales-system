Performa BI Sales System
========================

Point of sale and head office for butcher shops. One website, one server API and one installed Windows till.

| Part | Folder | What it is |
|---|---|---|
| Website | `src/` | Head office (`/app`), platform admin (`/admin`), browser till (`/pos`) |
| Server API | `src/server/` | Every `/api` route. `api/` only points Vercel at it, and `npm run dev` runs the same code |
| Database | `supabase/migrations/` | One schema per company, with row-level security |
| Windows till | `desktop/` | The same till screens, plus offline selling and direct device access |

Run it
------

```
cp .env.example .env     fill in your Supabase details
npm ci
npm run dev
```

In `.env`, the two `VITE_` values are public by design: the database rules protect the data. `SERVICE_ROLE` is the
secret one. It must never be committed or given a name starting with `VITE_`. `APP_URL` and `BUSINESS_TZ` are optional.

`npm run build` also checks that no server key ended up in the files it publishes, and stops if one did.
`npm test` runs the till's offline and device tests (run `npm --prefix desktop ci` first).

Go live
-------

1. In the Supabase SQL editor, run `supabase/migrations/012_security_sales_tills.sql`. It is safe to run twice.
2. Push to `main`. Do this straight after step 1: the new code needs the migration.
3. When you add a company, also add its schema under Supabase, Settings, API, Exposed schemas.

The Windows till
----------------

Build the installer on Windows or Linux (no Wine needed):

```
npm run till:installer
```

It appears in `desktop/release/`. To point it at another address, set `TILL_SERVER` when testing, or change
`DEFAULT_SERVER` in `desktop/src/main.ts`. The address can also be edited on the till's setup screen.

Set up a shop:

1. Head office, Setup, Devices: tick the scale, printer and drawer, choose the models, save.
2. Install the till app on the shop's PC. In head office press **Add Till** and type the code on the till.
3. On the till, open **Devices**: press **Find My Scale**, choose the printer's connection, press **Print Test**.

How it behaves:

- Every sale is written to the PC first, encrypted, then sent within a couple of seconds.
- With no internet it keeps selling and tries again every 30 seconds. A full sync also runs every 30 minutes.
- Each sale has its own id, so sending it twice records it once.
- Offline it can sell, weigh, print, open the drawer, earn cashback and clock staff in and out.
  Spending cashback, voids and goods in need the internet.
- The till holds its own key, never the service key. **Disconnect** in head office cuts it off.
- Unsent sales stay on the PC after an uninstall. They can only be opened by the same Windows user on the same PC.

Adding a new scale or printer
-----------------------------

Platform admin, **Device Catalogue** (super admins only). Shops can pick a new model at once; no new installer needed.
For a scale, paste a sample line from its manual to check it reads correctly.

Security rules to keep
----------------------

- `SERVICE_ROLE` stays on the server. Anything named `VITE_...` is public.
- Company membership and roles come from the company's own `users` table, never from the login's profile data.
- A new API route needs a manager unless it is added to the staff list in `src/server/access.ts`.
- New tables need RLS. Add tenant changes to `upgrade_tenant_schema()` so existing and new companies both get them.
