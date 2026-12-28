# hyllan

Pantry management web app.

## Development

Requires Node 24 (see `.nvmrc`) and Docker.

1. Copy the env file and start Postgres + self-hosted Supabase Auth (GoTrue):

   ```bash
   cp .env.example .env
   docker compose up -d
   ```

2. Install dependencies and apply the Drizzle migrations:

   ```bash
   npm install
   npm run db:migrate
   ```

3. Start the app:

   ```bash
   npm run dev
   ```

Open [http://localhost:3000](http://localhost:3000). [http://localhost:3000/api/health](http://localhost:3000/api/health) reports `{"status":"healthy"}` once it can query Postgres, `{"status":"unhealthy"}` (503) otherwise.

GoTrue runs standalone (not the full Supabase bundle) against the same Postgres instance, under its own `supabase_auth_admin` role — see `docker/postgres-init/`. Its `auth.users` table is created and migrated by GoTrue itself; Hyllan's own schema only references it via foreign key (`src/db/schema/auth.ts`). Hyllan writes directly to GoTrue's tables in two places: deleting an account removes its `auth.users` row (`src/lib/account.ts`), and `npm run db:migrate` registers the chat apps' OAuth client in `auth.oauth_clients` (`src/db/seed-oauth-client.ts`).

The app talks to GoTrue via `@supabase/ssr` (`src/lib/supabase/`), with `NEXT_PUBLIC_SUPABASE_URL` pointing at the app's own origin rather than GoTrue directly: since standalone GoTrue has no Kong in front of it, `next.config.ts` rewrites `/auth/v1/*` to `GOTRUE_API_EXTERNAL_URL`, playing Kong's usual path-prefixing role. `src/proxy.ts` refreshes the session (rotating GoTrue's refresh token) on every page request — required because Server Components can only read cookies, not set them. Server-side auth calls (`src/proxy.ts`, `src/lib/auth.ts`) skip that public rewrite when `GOTRUE_API_INTERNAL_URL` is set (staging/production — see `.env.example`), hitting GoTrue directly over the internal Docker network instead (`src/lib/supabase/internal-fetch.ts`, PER-272).

Chat apps connect to `/mcp` instead, with an OAuth access token rather than a session cookie, so `src/proxy.ts` skips it and `src/lib/mcp/authenticate.ts` checks the token (ADR 0009, ADR 0010). GoTrue's own OAuth server handles the login: it sends the person to `/oauth/consent` to approve or deny the app. All chat apps share one client ID, in `src/lib/mcp/oauth-client.ts` along with the redirect addresses it allows. See "Chat apps" below for how people connect one.

**Forgot/reset password** (`/forgot-password`, `/reset-password`) goes through GoTrue's `/recover` endpoint, which fails outright without SMTP configured — staging and production have real SMTP (PER-263), but local dev doesn't. Locally, GoTrue's Send Email Hook stands in for it instead: `compose.yaml`'s `auth` service posts the email payload to `src/app/api/auth/send-email-hook/route.ts` (verified via `src/lib/webhook-signature.ts`) rather than sending mail, and that route just logs the link a real email would have contained — copy it from `npm run dev`'s own terminal output to continue the flow by hand.

### Testing on a phone

The camera (barcode scanning) only works in a secure context, so plain `http://<LAN IP>:3000` won't do on a phone. Instead, on a Mac on the same Wi-Fi as the phone, run:

```bash
npm run dev:lan
```

`scripts/dev-lan.sh` serves the app over HTTPS on all interfaces at `https://<mac-name>.local:3000` (the Mac's Bonjour name, printed on start). On first run it creates a local CA and a certificate for that name, `localhost` and the LAN IP in `.certs/` (gitignored, never commit it — it holds the CA's private key), and reissues the certificate if the name or IP changes. It also points the browser bundle's auth origin (`NEXT_PUBLIC_SUPABASE_URL`) at that LAN origin and sends server-side auth calls straight to GoTrue. Set `PORT` to use a port other than 3000. macOS only.

The phone has to trust the CA once (`.certs/hyllan-dev-ca.crt`):

- **iPhone:** AirDrop the `.crt` to the phone, install the profile from Settings → Profile Downloaded, then enable full trust under Settings → General → About → Certificate Trust Settings.
- **Android:** copy the `.crt` to the phone, then Settings → Security → Encryption & credentials → Install a certificate → CA certificate.

Signup/password-reset emails won't arrive in this mode: GoTrue's send-email hook (`compose.yaml`) calls the app over plain http, which the HTTPS dev server doesn't answer. Sign in with an existing account (e.g. `npm run db:seed`'s) instead.

## Chat apps

People can see and change what's in their pantry from Claude, Claude Code, Cursor (now also called Grok Build) or VS Code. The "Connect a chat app" card on the Account page (`src/app/account/connect-chat-app.tsx`) shows the install's `/mcp` address, the client ID and the steps for each app. It works the same on self-hosted installs, with nothing extra to configure, but a chat app that connects from its own servers, such as Claude on the web, can only reach an install that is on the public internet.

"Disconnect all chat apps" on the same card revokes access for every app at once, since they share one client ID and Hyllan can't tell them apart. An app may keep its access for up to an hour afterwards, until its token expires.

Supporting another app means adding its redirect address to `src/lib/mcp/oauth-client.ts`, running `npm run db:migrate` to register it with GoTrue, and adding its steps to the card. See ADR 0009 for how the login works and ADR 0010 for what the tools do.

## Database

- `npm run db:generate` — diff `src/db/schema/app.ts` against the existing migrations and write a new one under `drizzle/`
- `npm run db:migrate` — apply pending migrations to `DATABASE_URL`, then register or update the chat apps' OAuth client in GoTrue's `auth.oauth_clients`. Needs GoTrue to have started at least once, and is safe to re-run.
- `npm run db:seed` — dev-only: creates a `dev@example.com` / `development` account (via GoTrue's `/signup`, same as a real signup) with a household and a handful of pantry items, so there's something to look at right after `npm run dev`. Safe to re-run — it skips item seeding if the account already has items.

## Screenshots

`npm run screenshots` captures every route and every modal/dialog state (`screenshots/scenarios.ts`) at a desktop (1280×800) and a mobile (375×667) viewport, so a PR can be reviewed visually without anyone running the app or signing in by hand. It's self-contained: it brings up the Docker stack, migrates, seeds each scenario's own account/household (`screenshots/seed.ts`, extending the `db:seed` helpers in `src/db/seed-support.ts`), and writes PNGs to `screenshots/output/` (gitignored) — no manual setup step first.

Authentication skips the signup/login forms entirely: `src/lib/testing/mock-session.ts` mints a session JWT directly, signed with `GOTRUE_JWT_SECRET` (the same secret GoTrue itself signs with) in the same claim shape a real login produces, and injects it as the session cookie. This is a testing-only utility, never imported from application code.

To capture a single scenario (or a subset) instead of the full catalog, pass Playwright's own `--grep`:

```bash
npm run screenshots -- --grep pantry-low-stock
```

In CI, a `pull_request`-only job (`.github/workflows/ci.yml`) runs the full catalog and uploads each image individually — a reviewer can open a PNG straight from the run's "Artifacts" section rather than downloading and unzipping a bundle. A `screenshots-all` zip of every image is uploaded alongside them for anyone who'd rather grab everything in one download. Both are retained for 2 days. The workflow also posts (or updates) a PR comment linking to each scenario's artifacts — GitHub gives no supported way to upload an image that renders inline in a comment from a workflow (an artifact's URL requires GitHub auth to open, so a plain markdown image tag pointing at one won't render), so this is a table of links rather than embedded images.

## Production deployment

Single-VPS, single Docker Compose stack — no Kubernetes, no split stacks, no WAL archiving/point-in-time recovery. See `docs/research/deployment-architecture.md` for the reasoning behind this shape.

**Sizing:** a 2 vCPU / 4 GB RAM / 40 GB SSD-class VPS (e.g. Hetzner CX22) is enough to run the app, Postgres, GoTrue, Caddy, and the backup job comfortably, with vertical resize as the growth path.

**Services** (`compose.yaml`, gated behind the `production` Compose profile so plain `docker compose up -d` for local dev is unaffected):

- `app` — the Next.js production build (`output: "standalone"`), built from the repo's `Dockerfile`
- `db` / `auth` — the same Postgres + GoTrue services local dev uses
- `proxy` — Caddy, reverse-proxying `DOMAIN` to `app` and `AUTH_DOMAIN` to `auth`, obtaining/renewing HTTPS certificates automatically (`Caddyfile`)
- `backup` — a small cron container (`docker/backup/`) that runs `pg_dump` (custom format) of the app database plus `pg_dumpall --globals-only` for roles, daily at 03:00, and ships both off-server via `rclone` if `BACKUP_RCLONE_REMOTE` is configured

Each service has a Compose `healthcheck`; `app` only starts serving once `db` and `auth` report healthy (`depends_on: condition: service_healthy`), and `proxy` waits on `app` and `auth` the same way.

**Deploying:**

```bash
cp .env.example .env
# Edit .env: DOMAIN, AUTH_DOMAIN, GOTRUE_SITE_URL, GOTRUE_API_EXTERNAL_URL,
# GOTRUE_JWT_SECRET, GOTRUE_JWT_KEYS, GOTRUE_JWT_KEY_ID, POSTGRES_PASSWORD,
# and (for off-server backups) BACKUP_RCLONE_REMOTE +
# RCLONE_CONFIG_<REMOTE>_* — see .env.example.
docker compose --profile production up -d --build
npm run db:migrate
```

DNS for both `DOMAIN` and `AUTH_DOMAIN` must already point at the VPS before starting `proxy`, so Caddy's ACME challenge can succeed.

**Restoring a backup:**

```bash
# Roles/grants first, then the app database itself
psql -h <host> -U postgres -f globals-<timestamp>.sql
pg_restore -h <host> -U postgres -d hyllan --clean --if-exists hyllan-<timestamp>.dump
```

Deployment config here is reviewed manually rather than covered by automated tests, per the project's testing strategy (`docs/research/testing-observability-strategy.md`).

**How this project's own staging/production actually deploy (Coolify):** the bare-VPS path above is the generic path for self-hosters not using Coolify (see `compose.coolify.yaml`'s own header comment); this project's real staging and production instances run on Coolify instead, from `compose.staging.yaml`/`compose.coolify.yaml`, each redeployed by hitting Coolify's `POST /api/v1/deploy` API rather than by hand.

- **Staging** redeploys automatically: `.github/workflows/ci.yml`'s `deploy-staging` job runs on every push to `main` that changes non-doc files, once the `build` and `e2e` jobs are both green, and triggers Coolify's staging app (`COOLIFY_STAGING_APP_UUID`).
- **Production** is manual only: `.github/workflows/deploy-production.yml`, run via `workflow_dispatch` from the Actions tab. It refuses to run against anything but `main`, re-checks that `build`/`e2e` are green on `main`'s current HEAD (not just at merge time), then triggers Coolify's production app (`COOLIFY_PROD_APP_UUID`) and polls the resulting deployment for up to 10 minutes until it reports `finished`. Pass `force: true` to force a clean `--no-cache` rebuild instead of reusing the commit's existing image.

Both jobs authenticate to Coolify via `vars.COOLIFY_URL` plus an environment-scoped `secrets.COOLIFY_STAGING_TOKEN`/`COOLIFY_PROD_TOKEN` (GitHub Environments `staging`/`production`) — configured in the repo's own Settings, not in `.env`.

A consequence worth knowing: merging a PR to `main` redeploys staging automatically (once CI passes) but never touches production — reaching production always requires someone to manually run "Deploy to production" from the Actions tab afterward.

## Observability

- **Application logs** — [Pino](https://github.com/pinojs/pino) (`src/lib/logger.ts`), JSON to stdout, captured by Docker's `json-file` log driver. `LOG_LEVEL` (default `info`) controls verbosity.
- **Postgres logs** — left at the `stderr` default (so `docker compose logs db` shows them like every other service), with `log_min_duration_statement` and `log_lock_waits` turned on (`compose.yaml`'s `db.command`) for slow-query and lock-contention visibility.
- **Caddy access logs** — left at Caddy's own default (structured JSON to stderr when not attached to a terminal, i.e. under Docker) — no extra config.
- **Docker log growth** — every service in `compose.yaml` sets a `max-size`/`max-file` `logging` block (`x-default-logging`), since the default `json-file` driver doesn't rotate on its own.
- **Error tracking** — unhandled errors are reported to a self-hosted [GlitchTip](https://glitchtip.com) instance (a lighter, Sentry-API-compatible alternative to self-hosted Sentry — see `docs/research/testing-observability-strategy.md` §6) via the standard `@sentry/nextjs` SDK and Next.js's `onRequestError` instrumentation hook (`src/instrumentation.ts`, `src/instrumentation-client.ts`, `src/sentry.server.config.ts`, `src/sentry.edge.config.ts`). Deploying GlitchTip itself is the operator's concern — set `GLITCHTIP_DSN` (server) and `NEXT_PUBLIC_GLITCHTIP_DSN` (client, must also be passed as a Docker build arg — see `Dockerfile`/`compose.yaml`'s `app.build.args`) to your GlitchTip project's DSN once it's deployed. Both unset (the `.env.example` default) runs with error reporting disabled — `Sentry.init()` with no DSN is a documented no-op. Source-map upload is intentionally disabled (`next.config.ts`'s `sourcemaps.disable`) since it targets Sentry's own release API, which GlitchTip doesn't implement.
- **Uptime monitoring** — once GlitchTip is deployed, configure its built-in uptime/heartbeat monitor against the deployed app's `/api/health` endpoint (`https://$DOMAIN/api/health`) rather than standing up a separate uptime tool — see GlitchTip's own docs for adding a check.

## Commits

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>[optional scope]: <description>

[optional body]

[optional footer(s)]
```

- **type** — one of `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- **scope** — optional, the area touched (e.g. `feat(auth): ...`).
- **description** — imperative, lower case, no trailing period.
- **Linear ticket** — Linear's GitHub integration auto-completes an issue whenever a PR whose branch name or commit references that issue's ID gets merged, regardless of whether that PR actually implements the fix. So the bare `(PER-XXX)` suffix, and that ticket's Linear-suggested branch name, are reserved for the commit/PR that actually finishes the work:
  - **Closing commit** (implements/finishes the ticket) — use the ticket's Linear-suggested branch name and append its ID in parentheses, e.g. `fix(pantry): correct low-stock threshold check (PER-251)`.
  - **Non-closing commit** (docs, ADRs, research, triage notes that relate to a ticket without finishing it) — do not use that ticket's Linear-suggested branch name. Reference the ticket in the commit body as `Refs PER-XXX` instead of the parenthetical suffix, so merging it doesn't auto-complete the issue.
- **Breaking changes** — mark with `!` after the type/scope (`feat(api)!: ...`) and explain in a `BREAKING CHANGE:` footer.

## Pull requests

Write PR descriptions in plain paragraphs and standard Markdown lists — don't insert manual line breaks inside a paragraph (e.g. one sentence or clause per line). GitHub's mobile app wraps each hard-broken line as its own block, so a paragraph written with mid-sentence breaks reads as a staircase of fragments on a phone. Let paragraphs wrap naturally; only start a new line for an actual new paragraph or list item. The same applies to this README and other Markdown docs in the repo — don't hard-wrap prose at a fixed column, let each paragraph/list item be one line in the source.

Don't attribute PRs to Claude and don't link the originating session. This means: no "Generated with Claude Code" footer, no `Co-Authored-By: Claude` trailer, and no link to the Claude Code session/conversation in the PR description or commit messages.

## Scripts

- `npm run dev` — start the dev server
- `npm run dev:lan` — start the dev server over HTTPS on the LAN for testing on a phone (see "Testing on a phone" above)
- `npm run build` — production build
- `npm run start` — run the production build
- `npm run lint` — ESLint
- `npm run typecheck` — TypeScript, no emit
- `npm test` — run unit/integration tests once (Vitest, including PGlite-backed integration tests)
- `npm run test:watch` — Vitest in watch mode
- `npm run test:e2e` — Playwright E2E tests; builds and runs a production server, so the Docker stack must be up and migrations applied first
- `npm run screenshots` — capture UI screenshots for every route/modal state at desktop and mobile viewports (see "Screenshots" above); self-contained, brings up the Docker stack itself
- `npm run format` / `npm run format:check` — Prettier
