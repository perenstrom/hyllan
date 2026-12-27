// Second half of `npm run db:migrate`: registers the chat apps' OAuth client
// in GoTrue's own table, in every environment. Not a Drizzle migration, and
// not done through GoTrue's API, for the reasons in ADR 0009.
import postgres from "postgres";

import { OAUTH_CLIENT_ID, OAUTH_REDIRECT_URIS } from "@/lib/mcp/oauth-client";

async function main() {
  // The deployed migrate container has no .env, only real variables.
  if (!process.env.DATABASE_URL) {
    process.loadEnvFile(".env");
  }

  const client = {
    id: OAUTH_CLIENT_ID,
    client_name: "Chat app",
    client_type: "public",
    registration_type: "manual",
    token_endpoint_auth_method: "none",
    // Not NULL: GoTrue fails to read a client without a string here.
    client_secret_hash: "",
    redirect_uris: OAUTH_REDIRECT_URIS.join(","),
    grant_types: "authorization_code,refresh_token",
    deleted_at: null,
  };

  const sql = postgres(process.env.DATABASE_URL!);
  try {
    await sql`
      INSERT INTO auth.oauth_clients ${sql(client)}
      ON CONFLICT (id) DO UPDATE SET ${sql(client)}, updated_at = now()
    `;
    console.log("OAuth client for chat apps is up to date.");
  } finally {
    await sql.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
