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
`npm run lint` checks the code. `npm test` runs the till's offline and device tests (run `npm --prefix desktop ci` first).

Go live
-------

1. In the Supabase SQL editor, run `supabase/migrations/013_support_refunds_cashup.sql` (after 012). It is safe to run
   twice. If you ever run 012 again, run 013 again straight after it.
   Then run `014_user_access.sql`. It adds the `user_access` table, which Forgot Password checks.
2. Push to `main`. Do this straight after step 1: the new code needs the migration.
3. On Vercel, set `APP_URL` to the live address, for example `https://sales.example.co.uk`. Links in emails use it.
4. In Supabase, Authentication:
   - URL Configuration: put the live address in Site URL, and the same address followed by `/**` in Redirect URLs.
   - Sign In / Providers: turn off "Allow new users to sign up". People are only added by a manager or the platform team.
   - Emails, SMTP Settings: connect your own email service. Supabase's built-in sender is only for testing, and without
     your own service most password emails will not arrive.
5. Open Admin, Health. The set-up checks at the top show anything still missing.

New companies: Admin, Tenants, Register New Customer. The company's data area is made reachable by the database function
`expose_company_schemas()`. From then on that setting replaces the "Exposed schemas" box in the Supabase dashboard. To go
back to the dashboard list, run `ALTER ROLE authenticator RESET pgrst.db_schemas; NOTIFY pgrst, 'reload config';`

Optional: set `ERROR_ALERT_URL` on Vercel to a Slack, Teams or Discord webhook. Each new server error is posted there once
a day. All errors are listed in Admin, Health either way.

Forgotten passwords
-------------------

- An email is sent only to a login with a `can_sign_in` row in the `user_access` table: an active user of an active
  company, or an active platform team member. The database keeps that table up to date; do not edit it by hand.
- The page gives the same answer, in about the same time, for every email. Nobody can use it to find out who is registered.
- At most 3 emails per person and 10 requests per connection in 15 minutes.
- The link works once. Until a new password is chosen it opens nothing else, and choosing one signs out every device.
- Passwords need at least 8 characters, and the common easy ones are refused.

Backups
-------

- Turn on Supabase's own daily backups (paid plans). They cover everything, including logins and PINs.
- Admin, Tenants, company, Download Backup saves one company to a file, without PINs or passwords. Restore Backup puts
  it into a new, empty company. The file holds customer details, so store it safely.

The Windows till
----------------

Build the installer on Windows or Linux (no Wine needed):

```
npm run till:installer
```

It appears in `desktop/release/`. To point it at another address, set `TILL_SERVER` when testing, or change
`DEFAULT_SERVER` in `desktop/src/main.ts`. The address can also be edited on the till's setup screen.

Release a new version: raise `version` in `desktop/package.json`, build, and upload the installer to an https address.
Then enter the version, link and printed checksum in Admin, Tills and Devices, Till Updates. Tills refuse any file that
does not match the checksum. Version 1.0.0 cannot update itself, so install 1.1.0 by hand.

Code signing (stops the Windows warning): buy a certificate, set `CSC_LINK` and `CSC_KEY_PASSWORD`, then build. Never
commit the certificate.

Signing in
----------

- One sign-in page, with email and password. The platform team goes to Admin. Managers choose Head Office or Till.
  Staff go straight to the till for their store.
- Opening a till in a browser signs that computer out of head office. The till has staff rights only; voids,
  refunds and cash movements ask for a manager's PIN. It stays open for 16 hours or until Logout.
- A PIN only says who is serving, inside a company and store already known. PINs are unique within a company.
- The installed Windows till is set up once with a code from head office, then staff only type a PIN, also offline.

Set up a shop:

1. Head office, Setup, Devices: tick the scale, printer and drawer, choose the models, save.
2. Install the till app on the shop's PC. In head office press **Add Till** and type the code on the till.
3. On the till, open **Devices**: press **Find My Scale**, choose the printer's connection, press **Print Test**.

How it behaves:

- Every sale is written to the PC first, encrypted, then sent within a couple of seconds.
- With no internet it keeps selling and tries again every 30 seconds. A full sync also runs every 30 minutes.
- Each sale has its own id, so sending it twice records it once.
- Offline it can sell, weigh, print, open the drawer, earn cashback and clock staff in and out.
  Spending cashback, voids, refunds, cash-up and goods in need the internet.
- The till holds its own key, never the service key. **Disconnect** in head office cuts it off.
- Unsent sales stay on the PC after an uninstall. They can only be opened by the same Windows user on the same PC.

Adding a new scale or printer
-----------------------------

Admin, **Tills and Devices** (super admins only). Shops can pick a new model at once; no new installer needed.
For a scale, paste a sample line from its manual to check it reads correctly.

Security rules to keep
----------------------

- `SERVICE_ROLE` stays on the server. Anything named `VITE_...` is public.
- Company membership and roles come from the company's own `users` table, never from the login's profile data.
- A new API route needs a manager unless it is added to the staff list in `src/server/access.ts`.
- New tables need RLS. Follow `upgrade_tenant_schema_013()` for tenant changes so existing and new companies both get them.
- Browsers cannot read or write company data directly. Everything goes through the API.
- The platform team enters a company only through support access: a reason, 60 minutes, and a line in that company's Logbook.
