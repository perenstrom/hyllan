// The one public OAuth client that every chat app and every install shares
// (ADR 0009). People type the ID into their chat app, so changing it would
// break the connections they already have.
export const OAUTH_CLIENT_ID = "de03791a-ef4a-4132-b776-756897553990";

// The port people set as Claude Code's callback port.
export const OAUTH_CALLBACK_PORT = 8787;

// GoTrue compares these exactly, down to the port and trailing slash.
export const OAUTH_REDIRECT_URIS = [
  // Claude
  "https://claude.ai/api/mcp/auth_callback",
  // Claude Code (with its callback port set to 8787) and Cursor
  `http://localhost:${OAUTH_CALLBACK_PORT}/callback`,
  // Cursor on the web
  "https://www.cursor.com/agents/mcp/oauth/callback",
  // VS Code
  "http://127.0.0.1:33418/",
  "http://127.0.0.1:33418",
  "https://vscode.dev/redirect",
];
