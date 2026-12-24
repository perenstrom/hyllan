import { getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/server";

// Read per call, not at module load: `next build` evaluates route modules
// without these set (see Dockerfile and ci.yml).

// The app's own public origin plus /mcp. Not derived from the request,
// whose URL is the container's own address behind the reverse proxy.
export function mcpUrl(): URL {
  return new URL("/mcp", process.env.NEXT_PUBLIC_SUPABASE_URL);
}

export function protectedResourceMetadataUrl(): string {
  return getOAuthProtectedResourceMetadataUrl(mcpUrl());
}

// Where a chat app's browser and backend reach GoTrue.
export function publicAuthUrl(): string {
  const url = process.env.GOTRUE_API_EXTERNAL_URL;
  if (!url) {
    throw new Error("GOTRUE_API_EXTERNAL_URL is not set");
  }
  return url;
}

// GoTrue's published signing keys, over the internal Docker network where
// there is one (see src/lib/supabase/internal-fetch.ts).
export function goTrueKeysUrl(): string {
  const base = process.env.GOTRUE_API_INTERNAL_URL || publicAuthUrl();
  return `${base}/.well-known/jwks.json`;
}
