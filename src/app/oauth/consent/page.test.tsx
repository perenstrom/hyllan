import { AuthApiError, AuthSessionMissingError } from "@supabase/supabase-js";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getAuthorizationDetails = vi.fn();
const approveAuthorization = vi.fn();
const denyAuthorization = vi.fn();
const getClaims = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getClaims,
      oauth: {
        getAuthorizationDetails,
        approveAuthorization,
        denyAuthorization,
      },
    },
  }),
}));

// Throws like the real one, so nothing after a redirect runs.
const redirect = vi.fn((url: string) => {
  throw new Error(`redirect: ${url}`);
});
vi.mock("next/navigation", () => ({ redirect }));

const { default: ConsentPage } = await import("./page");
const { decideAuthorization } = await import("./actions");

const ID = "abc123";
const LOGIN_AND_RETURN =
  "/login?next=%2Foauth%2Fconsent%3Fauthorization_id%3Dabc123";
const EXPIRED = "This request has expired";

const notFound = new AuthApiError(
  "authorization not found",
  404,
  "oauth_authorization_not_found",
);
const alreadyDecided = new AuthApiError(
  "authorization request cannot be processed",
  400,
  "validation_failed",
);

async function renderPage(authorizationId: string | string[] | undefined = ID) {
  render(
    await ConsentPage({
      searchParams: Promise.resolve({ authorization_id: authorizationId }),
    }),
  );
}

function decisionOf(decision: string, authorizationId = ID) {
  const formData = new FormData();
  formData.set("authorization_id", authorizationId);
  formData.set("decision", decision);
  return formData;
}

beforeEach(() => {
  vi.clearAllMocks();
  getClaims.mockResolvedValue({ data: { claims: { sub: "user-1" } } });
  getAuthorizationDetails.mockResolvedValue({
    data: {
      authorization_id: ID,
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      client: { id: "client-1", name: "Chat app" },
      user: { id: "user-1", email: "user@example.com" },
      scope: "openid profile email phone something:else",
    },
    error: null,
  });
});

describe("consent page", () => {
  it("says who is asking, for which account, and doesn't promise pantry access only", async () => {
    await renderPage();

    expect(
      screen.getByRole("heading", { name: "Connect a chat app?" }),
    ).toBeInTheDocument();
    expect(screen.getByText("claude.ai")).toBeInTheDocument();
    expect(screen.getByText("user@example.com")).toBeInTheDocument();
    expect(
      screen.getByText(/see and change what's in your pantry/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/\bonly\b.*pantry/i)).not.toBeInTheDocument();
  });

  it("sends a signed-out person to log in and come back", async () => {
    getClaims.mockResolvedValue({ data: null });

    await expect(renderPage()).rejects.toThrow(`redirect: ${LOGIN_AND_RETURN}`);
    expect(getAuthorizationDetails).not.toHaveBeenCalled();
  });

  it.each([
    ["ended the session", new AuthSessionMissingError()],
    [
      "no such account any more",
      new AuthApiError("User not found", 403, "user_not_found"),
    ],
  ])("asks for a new login when GoTrue has %s", async (_description, error) => {
    getAuthorizationDetails.mockResolvedValue({ data: null, error });

    await expect(renderPage()).rejects.toThrow(`redirect: ${LOGIN_AND_RETURN}`);
  });

  it("goes straight back to the chat app when it was approved before", async () => {
    getAuthorizationDetails.mockResolvedValue({
      data: { redirect_url: "https://claude.ai/callback?code=1" },
      error: null,
    });

    await expect(renderPage()).rejects.toThrow(
      "redirect: https://claude.ai/callback?code=1",
    );
  });

  it.each([
    ["expired", notFound],
    ["already decided", alreadyDecided],
  ])(
    "tells the person to start again when the request is %s",
    async (_description, error) => {
      getAuthorizationDetails.mockResolvedValue({ data: null, error });

      await renderPage();

      expect(
        screen.getByRole("heading", { name: EXPIRED }),
      ).toBeInTheDocument();
      expect(screen.getByText(/start again/i)).toBeInTheDocument();
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    },
  );

  it.each([
    ["missing", []],
    ["a path to another GoTrue endpoint", "../../logout"],
  ])(
    "never asks GoTrue about an ID that is %s",
    async (_description, authorizationId) => {
      await renderPage(authorizationId);

      expect(
        screen.getByRole("heading", { name: EXPIRED }),
      ).toBeInTheDocument();
      expect(getAuthorizationDetails).not.toHaveBeenCalled();
    },
  );

  it("doesn't pass an outage off as an expired request", async () => {
    getAuthorizationDetails.mockResolvedValue({
      data: null,
      error: new AuthApiError("boom", 500, "unexpected_failure"),
    });

    await expect(renderPage()).rejects.toThrow("boom");
  });

  it("denies the request when Deny is pressed", async () => {
    denyAuthorization.mockResolvedValue({ data: null, error: notFound });
    await renderPage();

    fireEvent.click(screen.getByRole("button", { name: "Deny" }));

    await waitFor(() => expect(denyAuthorization).toHaveBeenCalledWith(ID));
    expect(approveAuthorization).not.toHaveBeenCalled();
  });

  it("shows the expired state when the request expires before Approve is pressed", async () => {
    approveAuthorization.mockResolvedValue({ data: null, error: notFound });
    await renderPage();

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    expect(
      await screen.findByRole("heading", { name: EXPIRED }),
    ).toBeInTheDocument();
    expect(denyAuthorization).not.toHaveBeenCalled();
  });
});

describe("decideAuthorization", () => {
  it.each([
    ["approve", approveAuthorization, "https://claude.ai/callback?code=1"],
    [
      "deny",
      denyAuthorization,
      "https://claude.ai/callback?error=access_denied",
    ],
  ])("sends the person back after %s", async (decision, decide, url) => {
    decide.mockResolvedValue({ data: { redirect_url: url }, error: null });

    await expect(
      decideAuthorization(undefined, decisionOf(decision)),
    ).rejects.toThrow(`redirect: ${url}`);
  });

  it("only approves on an explicit approve", async () => {
    denyAuthorization.mockResolvedValue({
      data: { redirect_url: "https://claude.ai/callback" },
      error: null,
    });

    await expect(
      decideAuthorization(undefined, decisionOf("anything")),
    ).rejects.toThrow("redirect:");
    expect(approveAuthorization).not.toHaveBeenCalled();
  });

  it("never posts to GoTrue with an ID that is a path", async () => {
    await expect(
      decideAuthorization(undefined, decisionOf("approve", "../../logout")),
    ).resolves.toEqual({ expired: true });
    expect(approveAuthorization).not.toHaveBeenCalled();
  });
});
