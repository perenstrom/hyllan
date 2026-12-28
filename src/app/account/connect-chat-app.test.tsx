import { AuthApiError, AuthSessionMissingError } from "@supabase/supabase-js";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OAUTH_CLIENT_ID } from "@/lib/mcp/oauth-client";

const revokeGrant = vi.fn();
const getClaims = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getClaims, oauth: { revokeGrant } } }),
}));

// Throws like the real one, so nothing after a redirect runs.
const redirect = vi.fn((url: string) => {
  throw new Error(`redirect: ${url}`);
});
vi.mock("next/navigation", () => ({ redirect }));

const { ConnectChatApp } = await import("./connect-chat-app");
const { disconnectChatApps } = await import("./disconnect-chat-apps");

const LOGIN_AND_RETURN = "/login?next=%2Faccount";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://pantry.example.com");
  getClaims.mockResolvedValue({ data: { claims: { sub: "user-1" } } });
  revokeGrant.mockResolvedValue({ data: {}, error: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("ConnectChatApp", () => {
  it("shows this install's address and the client ID", () => {
    render(<ConnectChatApp />);

    expect(
      screen.getByRole("heading", { name: "Connect a chat app" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("https://pantry.example.com/mcp", { selector: "dd" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(OAUTH_CLIENT_ID, { selector: "dd" }),
    ).toBeInTheDocument();
  });

  it.each(["Claude", "Claude Code", "Cursor (Grok Build)", "VS Code"])(
    "has steps for %s",
    (app) => {
      render(<ConnectChatApp />);

      expect(screen.getByText(app, { selector: "summary" })).toBeVisible();
    },
  );

  it("disconnects every chat app and warns that access can linger", async () => {
    render(<ConnectChatApp />);
    expect(screen.getByText(/up to an hour/)).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Disconnect all chat apps" }),
    );

    expect(
      await screen.findByText("All chat apps disconnected."),
    ).toBeInTheDocument();
    expect(revokeGrant).toHaveBeenCalledExactlyOnceWith({
      clientId: OAUTH_CLIENT_ID,
    });
  });
});

describe("disconnectChatApps", () => {
  it("counts nothing being connected as done", async () => {
    revokeGrant.mockResolvedValue({
      data: null,
      error: new AuthApiError(
        "No active grant found for this client",
        404,
        "oauth_consent_not_found",
      ),
    });

    await expect(disconnectChatApps()).resolves.toEqual({ disconnected: true });
  });

  it("asks for a new login when signed out", async () => {
    getClaims.mockResolvedValue({ data: null });

    await expect(disconnectChatApps()).rejects.toThrow(
      `redirect: ${LOGIN_AND_RETURN}`,
    );
    expect(revokeGrant).not.toHaveBeenCalled();
  });

  it("asks for a new login when GoTrue has ended the session", async () => {
    revokeGrant.mockResolvedValue({
      data: null,
      error: new AuthSessionMissingError(),
    });

    await expect(disconnectChatApps()).rejects.toThrow(
      `redirect: ${LOGIN_AND_RETURN}`,
    );
  });

  it("never claims success when GoTrue fails", async () => {
    revokeGrant.mockResolvedValue({
      data: null,
      error: new AuthApiError("boom", 500, "unexpected_failure"),
    });

    await expect(disconnectChatApps()).rejects.toThrow("boom");
  });
});
