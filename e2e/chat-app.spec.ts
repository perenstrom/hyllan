import {
  Client,
  OAuthError,
  refreshAuthorization,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import { expect, test, type Page } from "@playwright/test";

import { OAUTH_CLIENT_ID } from "@/lib/mcp/oauth-client";

const CALLBACK_URL = "http://localhost:8787/callback";
const PASSWORD = "correct horse battery staple";

// A chat app as Hyllan sees one: the MCP SDK's own client, given nothing but
// the address and the client ID.
function createChatApp() {
  let authorizationUrl: URL | undefined;
  let discovery: OAuthDiscoveryState | undefined;
  let verifier = "";
  let tokens: StoredOAuthTokens | undefined;

  const authProvider: OAuthClientProvider = {
    redirectUrl: CALLBACK_URL,
    clientMetadata: {
      redirect_uris: [CALLBACK_URL],
      // Some apps ask for everything GoTrue advertises.
      scope: "openid profile email phone",
    },
    clientInformation: () => ({ client_id: OAUTH_CLIENT_ID }),
    tokens: () => tokens,
    saveTokens: (saved) => {
      tokens = saved;
    },
    redirectToAuthorization: (url) => {
      authorizationUrl = url;
    },
    saveCodeVerifier: (saved) => {
      verifier = saved;
    },
    codeVerifier: () => verifier,
    saveDiscoveryState: (saved) => {
      discovery = saved;
    },
    discoveryState: () => discovery,
  };
  const createTransport = () =>
    new StreamableHTTPClientTransport(new URL("http://localhost:3000/mcp"), {
      authProvider,
    });
  const createClient = () => new Client({ name: "e2e", version: "1.0.0" });

  return {
    // Finds out where to log in, from nothing but a 401.
    async startLogin(): Promise<string> {
      await expect(createClient().connect(createTransport())).rejects.toThrow(
        UnauthorizedError,
      );
      return authorizationUrl!.href;
    },
    async finishLogin(callbackParams: URLSearchParams): Promise<Client> {
      await createTransport().finishAuth(callbackParams);
      const client = createClient();
      await client.connect(createTransport());
      return client;
    },
    async refreshAccess(): Promise<void> {
      tokens = await refreshAuthorization(discovery!.authorizationServerUrl, {
        metadata: discovery!.authorizationServerMetadata,
        clientInformation: { client_id: OAUTH_CLIENT_ID },
        refreshToken: tokens!.refresh_token!,
      });
    },
  };
}

// Nothing listens on the chat app's callback address, so answer for it.
async function interceptCallback(page: Page) {
  await page.route(`${CALLBACK_URL}**`, (route) =>
    route.fulfill({ body: "Back in the chat app" }),
  );
}

async function waitForCallback(page: Page): Promise<URLSearchParams> {
  await page.waitForURL(`${CALLBACK_URL}**`);
  return new URL(page.url()).searchParams;
}

test("a chat app connects after signup and login, can use a tool, and loses access when disconnected", async ({
  page,
}) => {
  const email = `e2e-chat-app-${Date.now()}@example.com`;
  const chatApp = createChatApp();
  await interceptCallback(page);

  // Signed out and without an account: signing up leads back to the request.
  await page.goto(await chatApp.startLogin());
  await page.getByRole("link", { name: "Sign up" }).click();
  await expect(
    page.getByRole("heading", { name: "Create your account" }),
  ).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign up" }).click();
  await page.getByRole("button", { name: "Deny" }).click();
  expect((await waitForCallback(page)).get("error")).toBe("access_denied");

  // Signed out again, this time with an account to log in to.
  await page.context().clearCookies();
  await page.goto(await chatApp.startLogin());
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByText(email)).toBeVisible();
  await page.getByRole("button", { name: "Approve" }).click();

  const client = await chatApp.finishLogin(await waitForCallback(page));
  const result = await client.callTool({ name: "list_pantry_items" });
  expect(result.isError).toBeFalsy();
  expect(result.structuredContent).toEqual({ items: [] });
  await client.close();

  // Approved once, so connecting again skips the question.
  await page.goto(await createChatApp().startLogin());
  expect((await waitForCallback(page)).get("code")).toBeTruthy();

  await chatApp.refreshAccess();
  await page.goto("/account");
  await page.getByRole("button", { name: "Disconnect all chat apps" }).click();
  await expect(page.getByText("All chat apps disconnected.")).toBeVisible();
  await expect(chatApp.refreshAccess()).rejects.toThrow(OAuthError);

  // Connecting again needs a new approval.
  await page.goto(await createChatApp().startLogin());
  await expect(page.getByRole("button", { name: "Approve" })).toBeVisible();
});
