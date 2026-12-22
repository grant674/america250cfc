# America250 Community Futures Challenge — america250cfc.org

Source of truth for the **America250 Community Futures Challenge** site (a PMI U.S.
grant program, operated by Pacheco Ventures). Static pages + Netlify Functions +
an edge auth gate, backed by Supabase, Resend, and Anthropic.

> Recovered into version control 2026-06. Deployed manually (no CI). This repo is
> the durable source of truth — keep it in sync with production.

## Stack & layout
- **Static site** — plain HTML/CSS/JS at the repo root (`index.html`, `apply/`,
  `judge/`, `admin/`, `brand/`, `press/`, `contact/`, `privacy/`, `terms/`, `assets/`).
- **Netlify Functions** — `netlify/functions/*.mjs` (Supabase + Resend + Anthropic).
- **Edge function** — `netlify/edge-functions/auth.ts`: two-tier password gate
  (site + admin), canonical-host redirect, blocks serving of source paths.
- **Backend** — Supabase (Postgres + Storage). DB security model is documented in
  [`db/security-model.sql`](db/security-model.sql) (RLS, grants, triggers, cron).
- **Config** — `netlify.toml` (publish dir, functions, security headers/CSP).

## How it works
- Public form (`/apply/`) → **Cloudflare Turnstile** verified by `submit-application`
  → inserted via service role → an `AFTER INSERT` trigger runs AI screening
  (`screen-application` → Claude) → confirmation email via Resend.
- Applications closed December 1, 2026: the homepage is the "applications are
  closed" page (styles in `closed.css`) and `/apply/*` redirects to it
  (`netlify.toml`). `/demo/` (with a next-year signup) and `/demo2/` are the
  passcode-gated review versions (`DEMO_PASSWORD`, edge function).
- Judges sign in via magic link (`/judge/`), score blind (applicant identity is
  withheld at the DB level), data gated by Supabase RLS. A judge sees only the
  applications assigned to them.
- Pre-screening (admin, **Pre-screening** panel): narrows the pool to the 25
  finalists. **Pre-score** runs Claude over every application still in the
  running and scores it on the judges' five criteria (0-10 each, weighted to a
  total out of 100), blind to the applicant and organization name
  (`admin-prescore` function). The panel ranks the pool by that score and marks
  the top-25 cut line. Opening an application shows the reasoning, lets staff
  replace the AI scores with their own, and holds a six-point verification
  checklist (501(c)(3) status, organization, eligibility, conflicts, claims,
  duplicates) with lookup links (`admin-prescreen` function, audit-logged).
  **Select top 25** ticks the highest-ranked applications without a
  verification issue, ready to approve or send to judging. Judges never see
  pre-scores or verification. Schema in
  [`db/migrations/2026-12-02-prescreening.sql`](db/migrations/2026-12-02-prescreening.sql).
- Attachments: files applicants uploaded with their application are listed in
  the admin application drawer with Open and Download links (`admin-attachments`
  function). The bucket is private; the links are signed and expire after 15
  minutes. Staff only: judges do not see attachments. The PDF export can append them
  after each application (PDFs page for page, images one to a page), except in a
  blind copy.
- Copies for judges: the PDF export dialog can also download one PDF per
  application (zipped): the application without applicant or organization
  details, the fillable score sheet from `/judge/pdf.js`, then the applicant's
  uploaded files. The uploads usually name the organization, so these copies are
  not blind; the judge portal itself still shows no attachments. Scores typed
  into a copy can be uploaded on the judge's queue page as usual.
- IRS EIN check: `applications.ein_check` holds each EIN's status on the IRS's
  public lists (active 501(c)(3), revoked, not found, invalid) and whether the
  IRS name matches. It is matched offline against the IRS bulk files and loaded
  with SQL, not looked up live; see
  [`db/migrations/2026-12-02-ein-check.sql`](db/migrations/2026-12-02-ein-check.sql).
  The Pre-screening panel shows it per application, with an **IRS problems**
  filter. Federal tax-exempt status only, not state good standing.
- GuideStar: the verification card links to the organization's GuideStar
  (Candid) profile by EIN and has a field to record what staff saw there (seal
  level, no seal, no profile). It is a manual record; there is no automated
  lookup, which would need Candid's paid API.
- PDF export (admin): **Download as PDF** in an application's drawer, or
  **Export PDF** on a selection in the applications table or the Pre-screening
  panel, builds one PDF in the browser (`admin/pdf.js`, using the pdf-lib
  already vendored for the judge portal). Two options: include applicant and
  organization details (untick for a blind copy) and include the internal
  review (status, AI screening, pre-score, verification, judges' scores).
- Judging workflow (admin): tick the 25 finalists in the applications table →
  **Send to judging** → **Invite judge** for each judge → in **Judging →
  Assignments** tick which judge scores which finalist (or *Assign all to every
  judge*) → **Save assignments**. Stored in `judge_assignments`
  (`admin-assignments` function). The link beside each tick opens a score
  editor for entering or correcting a judge's scores on their behalf
  (`admin-score` function, audit-logged). Schema + RLS in
  [`db/migrations/2026-11-21-judge-assignments.sql`](db/migrations/2026-11-21-judge-assignments.sql).
- Staff `/admin/` dashboard (separate password) lists applications, scores, inbox,
  audit log; can re-screen, bulk-update status, notify finalists/winners.

## Deploying
Manual deploy via the Netlify CLI (authenticated as the site owner):
```bash
netlify deploy --site <SITE_ID> --dir . --functions netlify/functions   # draft → verify on the draft URL
netlify deploy --site <SITE_ID> --dir . --functions netlify/functions --prod
```
The CLI bundles the functions AND the edge function. Bump the `?v=N` query on any
changed CSS/JS so browsers refetch. DB/RLS changes are applied in Supabase (see
`db/security-model.sql`) — they are not part of the Netlify deploy.

## Secrets (Netlify env vars — never commit)
`SITE_PASSWORD`, `ADMIN_PASSWORD`, `TOUR_PASSWORD`, `DEMO_PASSWORD`, `NN_AUTH_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`,
`SUPABASE_ANON_KEY` (public by design), `ANTHROPIC_API_KEY`, `RESEND_API_KEY`,
`RESEND_INBOUND_SIGNING_SECRET`, `SCREENING_WEBHOOK_SECRET`, `TURNSTILE_SECRET_KEY`.
Tunable: `SCREENING_HOURLY_CAP` (default 200), `PRESCORE_MODEL` (default
`claude-opus-5-5`), `PRESCORE_EFFORT` (default `medium`).
