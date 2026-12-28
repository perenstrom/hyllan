import type { ReactNode } from "react";

import { OAUTH_CALLBACK_PORT, OAUTH_CLIENT_ID } from "@/lib/mcp/oauth-client";
import { mcpUrl } from "@/lib/mcp/urls";
import { DisconnectChatAppsForm } from "./disconnect-chat-apps-form";

export function ConnectChatApp() {
  const address = mcpUrl().href;
  const claudeCodeCommand = `claude mcp add --transport http --scope user --client-id ${OAUTH_CLIENT_ID} --callback-port ${OAUTH_CALLBACK_PORT} hyllan ${address}`;
  const cursorConfig = JSON.stringify(
    {
      mcpServers: {
        hyllan: { url: address, auth: { CLIENT_ID: OAUTH_CLIENT_ID } },
      },
    },
    null,
    2,
  );

  return (
    <>
      <h2 className="text-lg font-semibold text-black dark:text-zinc-50">
        Connect a chat app
      </h2>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        See and change what&apos;s in your pantry from a chat app. It needs this
        address and client ID, and there is no client secret.
      </p>

      <dl className="flex flex-col gap-3 text-sm">
        <Detail term="Address">{address}</Detail>
        <Detail term="Client ID">{OAUTH_CLIENT_ID}</Detail>
      </dl>

      <div className="divide-y divide-zinc-200 border-y border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        <AppSteps app="Claude">
          <li>
            On claude.ai, open{" "}
            <a
              href="https://claude.ai/customize/connectors"
              target="_blank"
              rel="noreferrer"
              className="underline"
            >
              your connectors
            </a>{" "}
            and add a custom connector.
          </li>
          <li>Paste the address.</li>
          <li>
            Choose to sign in with OAuth and your own OAuth client, then paste
            the client ID.
          </li>
          <li>
            Add the connector and press Connect. It then works in the desktop
            and mobile apps too.
          </li>
        </AppSteps>

        <AppSteps app="Claude Code">
          <li>
            Run this in a terminal:
            <Snippet>{claudeCodeCommand}</Snippet>
          </li>
          <li>
            Start Claude Code, type <code>/mcp</code> and pick hyllan to log in.
          </li>
        </AppSteps>

        <AppSteps app="Cursor (Grok Build)">
          <li>
            Add this to <code>~/.cursor/mcp.json</code>:
            <Snippet>{cursorConfig}</Snippet>
          </li>
          <li>Open Customize in the sidebar, turn hyllan on and log in.</li>
        </AppSteps>

        <AppSteps app="VS Code">
          <li>
            Run <code>MCP: Add Server</code> from the Command Palette and choose
            HTTP.
          </li>
          <li>Paste the address and name the server hyllan.</li>
          <li>
            When asked for a client ID, paste it. Leave the client secret empty.
          </li>
        </AppSteps>
      </div>

      <DisconnectChatAppsForm />
    </>
  );
}

function Detail({ term, children }: { term: string; children: string }) {
  return (
    <div>
      <dt className="text-zinc-600 dark:text-zinc-400">{term}</dt>
      <dd className="font-mono break-all text-black select-all dark:text-zinc-50">
        {children}
      </dd>
    </div>
  );
}

function AppSteps({ app, children }: { app: string; children: ReactNode }) {
  return (
    <details className="py-3 text-sm">
      <summary className="cursor-pointer font-medium text-black dark:text-zinc-50">
        {app}
      </summary>
      <ol className="mt-3 flex list-decimal flex-col gap-2 pl-5 text-zinc-600 dark:text-zinc-400">
        {children}
      </ol>
    </details>
  );
}

function Snippet({ children }: { children: string }) {
  return (
    <pre className="mt-2 rounded border border-zinc-200 bg-white p-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-black select-all dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-50">
      {children}
    </pre>
  );
}
