---
name: run-pharmaopt
description: Run, start, launch, drive or screenshot the PharmaOpt app (Vue 3 + Vite, offline SQLite in the browser), check a change in the real UI (POS register / caisse, sales, receipts, journal, products, backup, Arabic RTL, dark theme), run its tests, or query/seed the linked Supabase project. Use when asked to run PharmaOpt, take screenshots of it, verify a UI change, or run its test suite.
---

# Run PharmaOpt

PharmaOpt is a Vite + Vue 3 web app. In the default mode, its database is sql.js running in
the browser and stored in OPFS. The agent path is: start the Vite dev server on
**port 5188** with the SQLite adapter, then drive it with headless Chromium through
`.claude/skills/run-pharmaopt/driver.mjs` (playwright-core).

All paths are relative to the repo root. Commands are Git Bash on Windows (where this skill
was verified).

## Prerequisites (once)

```bash
npm ci
(cd .claude/skills/run-pharmaopt && npm install --no-audit --no-fund)   # playwright-core for the driver
```

The driver needs a headless Chromium in the Playwright cache
(`%LOCALAPPDATA%\ms-playwright\chromium_headless_shell-*`). Any build works: the driver
takes the newest one it finds. If there is none, run `npx playwright-core install chromium-headless-shell`.

`data/pharmaopt.db` is **git-ignored** (the whole `data/` folder is, except the
tracked source xlsx). On a fresh clone, build it first. Both `vite` and `vite build`
fail without it:

```bash
npm run db:build          # ~5 s, writes data/pharmaopt.db (5 709 medicines) from data/sources/*.xlsx
```

## Run (agent path)

```bash
# 1. dev server, local database, in the background (Bash tool: run_in_background)
VITE_DB_ADAPTER=sqlite npx vite --port 5188 --strictPort > "$TEMP/pharmaopt-vite.log" 2>&1

# 2. wait until it answers
for i in $(seq 1 30); do curl -s -o /dev/null -w "%{http_code}" http://localhost:5188/ | grep -q 200 && break; sleep 1; done

# 3. drive it
node .claude/skills/run-pharmaopt/driver.mjs smoke --out "$TEMP/pharmaopt-shots"
node .claude/skills/run-pharmaopt/driver.mjs shot products --locale ar --theme dark --out "$TEMP/pharmaopt-shots"
node .claude/skills/run-pharmaopt/driver.mjs pos --out "$TEMP/pharmaopt-shots"
```

- `smoke`:
  1. logs in as `manager@demo.com` / `demo1234`;
  2. dashboard;
  3. products: searches "paracetamol", applies 4 filters (not reimbursed, generic, 500 mg, ≤ 50 DH) and opens the "Fiche médicament" of the first result;
  4. journal: enters `Doliprane` / `25,50` twice, cancels one line with a reason, opens its history;
  5. switches the app to Arabic and checks `dir=rtl`;
  6. backup screen.

  Screenshots are `1-dashboard.png`, `2-products.png`, `2b-products-filters.png`, `2c-product-sheet.png`, then `3-…` to `5-backup-ar.png`.
- `pos` (register / caisse):
  1. `#/invoices/new`: searches "doliprane", clicks the first tile twice (ticket 44,40 DH);
  2. F9 opens the payment pad, picks the 100 DH note, confirms: "Vente enregistrée", change 55,60 DH;
  3. `#/invoices` (sales list, today's KPIs), opens the sale, cancels it with a reason
     (status "Annulée" + banner with the reason);
  4. `#/settings/pos`: fills the receipt header, saves;
  5. register in Arabic, checks `dir=rtl`.

  Screenshots `pos-1-register.png` to `pos-9-register-ar.png`. Stable hooks are `data-testid`
  attributes (`register-search`, `product-tiles`, `pay`, `confirm-payment`, `sale-done`, …).
  The bundled catalogue has no stock (`NULL` = not tracked), so sales never block on stock here;
  stock rules are covered by `src/stores/invoicesPos.test.js`.
- `shot <route> [--locale fr|ar] [--theme light|dark]`: logs in, opens `#/<route>`,
  prints the start of `<main>` text and saves one screenshot. Routes include `dashboard`,
  `journal`, `products`, `categories`, `team`, `backup`, `profile`, `invoices/new`
  (register), `invoices`, `clients` and `settings/pos`.
- Options: `--base http://localhost:5188/` and `--out DIR` (default `./shots`).
- Exit code 1 if a step fails (it then saves `failure.png`) or if the page logged a console error.
  Always **open the PNGs** and check them; a passing run can still show a broken layout.
- Each run uses a fresh browser profile, so the app starts from `data/pharmaopt.db`.
  Journal lines from one run never appear in the next.

Stop the server. Stopping the background task leaves the `node vite` child running, so kill it by port:

```bash
netstat -ano | grep ":5188 .*LISTEN"      # last column = PID
taskkill //PID <pid> //F //T
```

## Tests and lint

```bash
powershell -NoProfile -c "Set-Location 'C:\Users\BXSW0279\Desktop\Projects\pharmaopt'; npx vitest run"
npm run lint
```

Expected: 17 files and 183 tests pass, and lint prints nothing. Run vitest from a working directory
whose drive letter is **uppercase `C:`**; see Gotchas.

## Supabase (linked project)

The Supabase CLI is logged in and linked (`supabase/.temp/project-ref`). Read the
remote state through it. The claude.ai Supabase connector does **not** see this
project ("You do not have permission").

```bash
supabase migration list --linked
supabase db query --linked "select count(*) from products"
supabase db push --dry-run            # then: echo Y | supabase db push
npm run db:export-supabase -- <organization_id>   # SQL files in supabase/.temp/catalog-export/
supabase db query --linked -f supabase/.temp/catalog-export/01-categories.sql   # then each file, in order
```

## Gotchas

- **Your `.env` says `VITE_DB_ADAPTER=supabase`.** Without the `VITE_DB_ADAPTER=sqlite`
  prefix, the dev server talks to the real Supabase project. A variable set in the shell
  wins over `.env` in Vite.
- **Port 5179 is the user's own dev server** (Supabase mode). Leave it alone; use 5188.
- **Edge cannot be automated on this machine.** It is managed by policy and fails with
  "DevTools remote debugging is disallowed by the system admin", then times out.
  Use the Playwright Chromium.
- **playwright-core wants one exact Chromium build** (1.65.2 → build 1255), but the cache
  had 1248. The driver falls back to the newest cached headless shell rather than
  downloading again.
- **Vitest breaks if the shell's working directory is spelled `c:\…` (lowercase drive
  letter).** Every file then fails with "Vitest failed to find the current suite" or
  "Cannot read properties of undefined (reading 'config')". On Windows, Node loads the
  same module twice under the two spellings. The Bash tool's working directory can turn
  lowercase after a `cd`, so run vitest through `powershell Set-Location 'C:\…'` as above.
  The `RUN` line must show `C:/Users/...`.
- **Do not edit a Supabase migration that is already applied.** The remote keeps the old version
  and `db push` will not reapply it. Add a new dated migration and update
  `supabase/schema.sql`. `supabase/schema.test.js` checks that the migrations, applied in
  order, give exactly the same schema as `schema.sql`.
- OPFS persists only within one browser profile. To test "data survives a reload", reload
  the same page; a new driver run always starts empty.
- In Arabic, some labels stay in French: "Tout sélectionner" and the category names
  (data, not labels). Pagination is translated.
- **Vite reloads the page whenever a file under the project changes**, including downloads.
  `data/sources/**` is excluded in `vite.config.js` so `npm run db:fetch-ammps` can run
  next to a driver session; anything else written into the project mid-run reloads the page
  and the step times out.
- **The local adapter writes `created_at` on every insert and `updated_at` on every update.**
  A table without those columns fails only when that path first runs (it bit
  `invoice_items` and `invoices`, hidden for months behind a disabled feature).
  `_ensurePosSchema()` in `SQLiteAdapter.js` adds them; do the same for any new table.
- **Local roles map onto pharmacy roles** for the POS rights: `manager` = titulaire
  (always every right), `agent` = caissier. `manager@demo.com` can therefore sell, discount
  and cancel.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `[UNRESOLVED_IMPORT] Could not resolve '../../../data/pharmaopt.db?url'` | `npm run db:build` |
| `browserType.launch: Executable doesn't exist at …chromium_headless_shell-1255…` | Handled by the driver fallback; if no build is cached at all: `npx playwright-core install chromium-headless-shell` |
| Driver times out launching `msedge.exe` | Do not set `PW_EXE` to Edge (see Gotchas) |
| All 15 test files fail with "no tests" | Lowercase-drive working directory; run vitest through `powershell Set-Location 'C:\…'` |
| `Port 5188 is already in use` | An old vite is still running: `netstat` + `taskkill` as above |
| `list_tables`: "You do not have permission" (Supabase connector) | Use the `supabase` CLI with `--linked` instead |
