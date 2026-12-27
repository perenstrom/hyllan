import { mcpUrl, publicAuthUrl } from "@/lib/mcp/urls";

// The auth address is only known at runtime, so this must not be
// prerendered by `next build`.
export const dynamic = "force-dynamic";

// Protected resource metadata (RFC 9728): how a chat app that got a 401
// from /mcp finds out where to log in.
export function GET() {
  return Response.json({
    resource: mcpUrl().href,
    authorization_servers: [publicAuthUrl()],
    bearer_methods_supported: ["header"],
    resource_name: "Hyllan",
  });
}
