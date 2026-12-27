import { createMcpHandler } from "@modelcontextprotocol/server";

import { authenticate } from "@/lib/mcp/authenticate";
import { createMcpServer } from "@/lib/mcp/server";

// The MCP endpoint chat apps connect to (ADR 0009, ADR 0010). Stateless:
// every request carries its own token and gets its own server, so there is
// no session to keep between requests or lose on deploy.
async function handle(request: Request): Promise<Response> {
  const auth = await authenticate(request);
  if (auth instanceof Response) {
    return auth;
  }

  const handler = createMcpHandler(() => createMcpServer(auth.householdId), {
    // Subscriptions announce changes to the tool list, which never changes
    // here. Refusing them keeps chat apps from holding idle streams open.
    maxSubscriptions: 0,
  });
  return handler.fetch(request);
}

// GET and DELETE belong to sessions, which the SDK answers with a 405.
// They're exported so that a missing token still gets its 401 first.
export { handle as DELETE, handle as GET, handle as POST };
