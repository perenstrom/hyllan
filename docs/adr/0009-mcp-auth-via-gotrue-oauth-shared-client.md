# The MCP server authenticates through GoTrue's own OAuth 2.1 server, with one fixed public client for every install

The MCP server lets a chat client act on one household. It uses Authorization Code + PKCE against GoTrue's native OAuth 2.1 authorization server, with no shim in front and no separate API-token system for MCP. Hosted and self-hosted installs use the same flow. See [the GoTrue research](../research/mcp-oauth-gotrue.md) for what GoTrue supports.

Every install ships the same single public client (no secret). GoTrue's admin endpoint always assigns a random `client_id`, so the client is seeded straight into GoTrue's `oauth_clients` table by a repeatable script that runs as part of `npm run db:migrate`. GoTrue has no consent page of its own, so the Next.js app hosts a small one: GoTrue redirects to it with an `authorization_id`, and it reads and then approves or denies that authorization through GoTrue's API. GoTrue skips the page once a client has been approved.

OAuth access tokens have the same JWT structure and signing key as normal session tokens, so the existing session validation covers them. The household is resolved from the token's user with the same lookup the website uses, then passed as an explicit `householdId` to the functions in `src/lib`. There are no scopes in v1: any token issued through the OAuth flow can use every tool, and extra scopes a client requests are ignored.

The endpoint is `/mcp` on the app's own domain. It only accepts tokens with a `client_id` claim, which website session tokens lack. That approximates the audience check the MCP spec requires: GoTrue accepts a `resource` parameter but doesn't put it in the token's audience.

A request without a valid token gets a 401. Tokens that can't be ours are rejected without calling GoTrue: any that aren't ES256, have no key ID, or have a key ID missing from the cached keys. An unknown key ID refreshes the cached keys at most about once a minute, so key rotation still works. Supabase's `getClaims` alone isn't enough here, because it calls GoTrue for each of those cases and would turn a flood of junk tokens into a flood of GoTrue requests. There is no limit per IP address, since requests from a hosted chat app may share a few addresses across many households.

If GoTrue's keys can't be fetched or the database is down, the answer is a 503 and an error report, because a 401 could make chat apps ask people to log in again when the fault is Hyllan's. A valid token whose account has been deleted gets a 401. Failed checks log only a reason, never any part of the token. Missing and expired tokens are routine and log at `debug`; the rest log at `info`.

## Consequences

- GoTrue compares redirect addresses exactly, including the port, so the seed lists each supported app's addresses and a new app needs a new release. v1 lists Claude, Claude Code (with its callback port fixed to 8787, which Cursor also uses), Cursor (now also called Grok Build) and VS Code:
  - `https://claude.ai/api/mcp/auth_callback`
  - `http://localhost:8787/callback`
  - `https://www.cursor.com/agents/mcp/oauth/callback`
  - `http://127.0.0.1:33418/` and `http://127.0.0.1:33418`
  - `https://vscode.dev/redirect`
- Users enter the client ID along with the address, both shown on the Account page with steps for each app. ChatGPT is left out, because its redirect address differs per connection unless the server returns an `iss` value, which GoTrue doesn't.
- Hyllan can't tell chat apps apart. Approving one also approves the others for that login, and disconnecting, from the Account page, removes them all.
- Tokens are verified locally, so a disconnected app can keep access until its token expires, up to an hour.
- We found nothing in GoTrue that stops these tokens from calling its account endpoints, so the consent page must not promise access to the pantry only.
- `GOTRUE_JWT_ISSUER` must be set to the auth domain. Without it GoTrue publishes an empty issuer and relative endpoint addresses, which clients can't use.

Client ID Metadata Documents, where a client is identified by a URL it hosts, are the planned successor once GoTrue supports them. They would remove the copied client ID, bring in ChatGPT and let Hyllan tell apps apart.

## Considered Options

- Dynamic Client Registration: rejected. GoTrue has it off by default, and the MCP spec has moved from recommending it to deprecating it. Reconsidered as a way to support ChatGPT in v1 and rejected again: anyone could register an app under any name.
- Waiting for GoTrue to support Client ID Metadata Documents: rejected; the work is an unmerged pull request with no known date, and most of v1 carries over.
- Seeding the client in a Drizzle migration: rejected; the integration tests run every migration against a stub without GoTrue's client table, and a script keeps the redirect addresses in one place.
- Embedding the household ID as a custom token claim: rejected; the existing user-to-household lookup already answers it.
- Separate auth paths for hosted and self-hosted installs: rejected; the shared client makes one flow work for both.
