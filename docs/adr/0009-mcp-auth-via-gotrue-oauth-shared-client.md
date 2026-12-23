# The MCP server authenticates through GoTrue's own OAuth 2.1 server, with one fixed public client for every install

The planned MCP server (not built yet) lets a chat client act on one household. It uses Authorization Code + PKCE against GoTrue's native OAuth 2.1 authorization server, with no shim in front and no separate API-token system for MCP. Hosted and self-hosted installs use the same flow. See [the GoTrue research](../research/mcp-oauth-gotrue.md) for what GoTrue supports.

Every install ships the same single public client (no secret). GoTrue's admin endpoint always assigns a random `client_id`, so the client is seeded straight into GoTrue's `oauth_clients` table by a migration or seed. GoTrue has no consent page of its own, so the Next.js app hosts a small one: GoTrue redirects to it with an `authorization_id`, and it reads and then approves or denies that authorization through GoTrue's API. GoTrue skips the page once a client has been approved.

OAuth access tokens have the same JWT structure and signing key as normal session tokens, so the existing session validation covers them. The household is resolved from the token's user with the same lookup the website uses, then passed as an explicit `householdId` to the functions in `src/lib`. There are no scopes in v1: any valid token can use every tool.

## Considered Options

- Dynamic Client Registration: rejected. GoTrue has it off by default, and the MCP spec has moved from recommending it to deprecating it.
- Embedding the household ID as a custom token claim: rejected; the existing user-to-household lookup already answers it.
- Separate auth paths for hosted and self-hosted installs: rejected; the shared client makes one flow work for both.
