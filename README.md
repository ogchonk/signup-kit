# signup-kit

One tested sign-up for every site: a **waitlist** (address + one welcome email) or a **newsletter**
(double opt-in), on Vercel, backed by Supabase and Resend. Each site keeps only a config object,
thin route files and its own form markup. A fix here reaches every site by bumping one version.

The design, the behaviour contract and the review record are in the plan:
`plans/2026-10-08-signup-uniform-waitlist-newsletter.md`.

## Install

```json
"@ogchonk/signup-kit": "https://github.com/ogchonk/signup-kit/releases/download/v0.1.1/ogchonk-signup-kit-0.1.1.tgz"
```

Releases are immutable and built in GitHub Actions with a provenance attestation; lockfiles pin
each tarball's hash.

## Use

Next.js App Router (`app/api/waitlist/route.ts`):

```ts
import { createWaitlistPost } from "@ogchonk/signup-kit/next"
import { site } from "@/lib/signup-config"
export const runtime = "nodejs"
export const maxDuration = 30
export const POST = createWaitlistPost(site)
```

Plain Vercel function (`api/subscribe.js`):

```js
module.exports = require("@ogchonk/signup-kit/node").createWaitlistHandler(require("../signup-config"))
```

Config (`defineSite` validates it at import time):

```ts
import { defineSite } from "@ogchonk/signup-kit/core"
export const site = defineSite({
  site: "ntabc", kind: "waitlist", url: "https://ntabc.co", table: "ntabc_waitlist_signups",
  from: "NTABC <che@ntabc.co>", replyTo: "yola@robbychoate.com", signer: "NTABC",
  sources: ["ntabc-landing"],
  paths: { unsubscribePage: "/api/unsubscribe", unsubscribeApi: "/api/unsubscribe" },
  copy: { welcome: { subject: "…", greeting: "…", body: "…", button: "Unsubscribe", note: "…" } },
})
```

A newsletter can send its own confirmation email with the optional `confirmMail`:

```ts
import { esc } from "@ogchonk/signup-kit/core"
// in defineSite({ kind: "newsletter", … })
confirmMail: ({ link, now }) =>
  now < new Date("2027-01-02T06:00:00Z")
    ? { subject: "…", text: `… ${link}`, html: `… <a href="${esc(link)}">Confirm</a>` }
    : null, // the standard email, from copy.confirm
```

It must be synchronous, and both `text` and `html` must contain the link. If it throws or returns
something unusable, one line is logged and the standard email goes out instead.

To get a short email each time someone confirms, set `confirmAlert: "you@example.com"` on a newsletter. It goes out
after the reply, takes nothing from the daily send pool, and a failure is only logged. Times are shown in
`alertTimeZone` (default `America/Chicago`).

Environment (names configurable per site): `RESEND_API_KEY`, `SIGNUP_SECRET`, `SUPABASE_URL`,
`SUPABASE_SECRET_KEY` (falls back to `SUPABASE_SERVICE_ROLE_KEY`), and for newsletters
`RESEND_WEBHOOK_SECRET`. Missing or malformed secrets answer 503, never a crash.

Database (all idempotent): `sql/001_shared_infra.sql` once per project. Per waitlist:
`sql/010_waitlist_table.sql.tmpl` (structure; safe while a site's old code is still live), then
`sql/011_waitlist_constraints.sql.tmpl` at that site's cutover (row checks old code may violate).
Per newsletter: `sql/020_newsletter_table.sql.tmpl`.

Non-production traffic (`VERCEL_ENV` other than `production`) shares one `dev` pool of 5 sends a day.

## Set up a new site

`signup-kit setup` adds either process to a site in one run. Every step checks before it acts and
prints `exists`, `created`, `skipped (…)`, `needs owner (…)` or `blocked (…)`. Re-running it on a site
that is already set up changes nothing. Normally the `/add-waitlist` and `/add-newsletter` Claude Code
skills run it; by hand:

```
node dist/cli.js setup --kind waitlist --domain example.com --dir ../example \
  --repo owner/example --vercel-project example --signer "Example" --dry-run
```

Steps: preflight, Resend domain (stops at the free plan's 3-domain limit), Resend sending key,
Supabase secret key, shared send pool, subscriber table, link-signing secret, bounce webhook
(newsletter), Vercel firewall rule (`--firewall deferred` to skip by owner decision), mail DNS,
Google Workspace alias, code wiring (branch, config and route files from `templates/`), pull request,
live probe.

Secrets are read at run time and never printed: `SUPABASE_ACCESS_TOKEN` (environment), a full-access
Resend key in the macOS Keychain item `signup-kit-resend-admin`, and Namecheap credentials in
`~/.namecheap-api.env`. Namecheap's `setHosts` replaces a domain's whole record set, so DNS writes keep
every existing record, save a backup, and only run with `--confirm-dns <domain>`.

Also: `signup-kit probe --url <deployment> --path <signup path>` (the behaviour contract against a live
deployment) and `signup-kit health` (bounces and complaints per sending domain, last 7 days).

## Develop

`pnpm test` (unit), `pnpm test:db` (real Postgres plus PostgREST: `DATABASE_URL` and
`POSTGREST_URL`, or local containers on ports 55432 and 53000 — see `.github/workflows/ci.yml` for the
settings), `pnpm typecheck`, `pnpm lint`, `pnpm build`.

Site tests use `@ogchonk/signup-kit/testing`: `fakeStore()`, `fakeMailer()`,
`fakeResolver(["nomail.example"])`, `fakeEnv()`, `runContract(handler)`.
