// @vitest-environment node
import path from "node:path";
import { inspect } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import * as schema from "@/db/schema";
import { households } from "@/db/schema";
import { addLocation } from "@/lib/locations";
import { addPantryItem } from "@/lib/pantry-items";
import { mintAccessToken } from "@/lib/testing/mock-session";
import { createSigningKey, type SigningKey } from "@/lib/testing/oauth-tokens";

const USER_ID = "11111111-1111-1111-1111-111111111111";
const OTHER_USER_ID = "22222222-2222-2222-2222-222222222222";
const APP_ORIGIN = "https://app.example.com";
const MCP_URL = `${APP_ORIGIN}/mcp`;
const KEYS_URL = "http://auth:9999/.well-known/jwks.json";

const mocks = vi.hoisted(() => ({
  db: undefined as unknown,
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  captureException: vi.fn(),
}));

vi.mock("@/db/client", () => ({
  get db() {
    return mocks.db;
  },
}));
vi.mock("@/lib/logger", () => ({ logger: mocks.log }));
vi.mock("@sentry/nextjs", () => ({ captureException: mocks.captureException }));

describe("/mcp", () => {
  const pglite = new PGlite();
  const db = drizzle(pglite, { schema });
  const fetchKeys = vi.fn<typeof fetch>();
  let signingKey: SigningKey;
  let handle: (request: Request) => Promise<Response>;
  let getMetadata: () => Response;
  let householdId: string;
  let otherHouseholdId: string;

  beforeAll(async () => {
    // GoTrue owns and migrates auth.users itself — see
    // household.integration.test.ts for the same pattern.
    await pglite.exec(`
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      INSERT INTO auth.users (id) VALUES ('${USER_ID}'), ('${OTHER_USER_ID}');
    `);
    await migrate(db, {
      migrationsFolder: path.join(process.cwd(), "drizzle"),
    });
    const [household, otherHousehold] = await db
      .insert(households)
      .values([{ userId: USER_ID }, { userId: OTHER_USER_ID }])
      .returning();
    householdId = household.id;
    otherHouseholdId = otherHousehold.id;

    const fridge = await addLocation(db, household.id, "Fridge");
    const seed = [
      { name: "Rice", quantity: "1.5", unit: "kg", minimumQuantity: "1" },
      { name: "Milk", quantity: "0.5", unit: "l", minimumQuantity: "2" },
      { name: "Eggs", quantity: "0", unit: "count", minimumQuantity: "6" },
      { name: "Saffron", quantity: "0", unit: "g" },
    ] as const;
    for (const item of seed) {
      await addPantryItem(db, household.id, item);
    }
    await addPantryItem(db, household.id, {
      name: "Rice",
      quantity: "2",
      unit: "kg",
      locationId: fridge.id,
    });
    await addPantryItem(db, otherHousehold.id, {
      name: "Someone else's caviar",
      quantity: "1",
      unit: "count",
    });
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.db = db;
    signingKey = await createSigningKey("key-1");
    fetchKeys.mockImplementation(async () =>
      Response.json({ keys: [signingKey.publicJwk] }),
    );
    vi.stubGlobal("fetch", fetchKeys);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", APP_ORIGIN);
    vi.stubEnv("GOTRUE_API_INTERNAL_URL", "http://auth:9999");

    // A fresh module per test, so no test inherits another's cached keys.
    vi.resetModules();
    ({ POST: handle } = await import("./route"));
    ({ GET: getMetadata } =
      await import("../.well-known/oauth-protected-resource/mcp/route"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await pglite.close();
  });

  async function connect(
    token: string,
    protocol: "legacy" | { pin: string } = "legacy",
  ) {
    const client = new Client(
      { name: "test-chat-app", version: "1.0.0" },
      { versionNegotiation: { mode: protocol } },
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL(MCP_URL), {
        authProvider: { token: async () => token },
        fetch: (url, init) => handle(new Request(url, init)),
      }),
    );
    return client;
  }

  // What the SDK's client hides: the raw status and headers.
  function post(
    authorization?: string,
    body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    contentType = "application/json",
  ) {
    return handle(
      new Request(MCP_URL, {
        method: "POST",
        headers: {
          "content-type": contentType,
          accept: "application/json, text/event-stream",
          ...(authorization ? { authorization } : {}),
        },
        body,
      }),
    );
  }

  function postToken(token: string) {
    return post(`Bearer ${token}`);
  }

  function advanceClock(ms: number) {
    // Only Date is faked, so PGlite and the stubbed fetch keep running.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ms });
  }

  function expectNothingLoggedAbout(token: string) {
    const output = JSON.stringify([
      ...Object.values(mocks.log).flatMap((log) => log.mock.calls),
      ...mocks.captureException.mock.calls.map(([error]) => [
        String(error),
        error,
      ]),
    ]);
    for (const part of token.split(".")) {
      expect(output).not.toContain(part);
    }
  }

  describe("list_pantry_items", () => {
    it.each([
      ["2025", "legacy" as const],
      ["2026", { pin: "2026-07-28" }],
    ])(
      "returns the token's household's items, with totals across Locations (%s protocol)",
      async (_, protocol) => {
        const token = await signingKey.signToken({ sub: USER_ID });
        const client = await connect(token, protocol);

        const result = await client.callTool({ name: "list_pantry_items" });

        const expected = {
          items: [
            {
              name: "Rice",
              quantity: 3.5,
              unit: "kg",
              minimumQuantity: 1,
              status: "in-stock",
            },
            {
              name: "Milk",
              quantity: 0.5,
              unit: "l",
              minimumQuantity: 2,
              status: "low-stock",
            },
            {
              name: "Eggs",
              quantity: 0,
              unit: "count",
              minimumQuantity: 6,
              status: "out-of-stock",
            },
            {
              name: "Saffron",
              quantity: 0,
              unit: "g",
              minimumQuantity: null,
              status: "empty",
            },
          ],
        };
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toEqual(expected);
        expect(result.content).toEqual([
          { type: "text", text: JSON.stringify(expected) },
        ]);
      },
    );
  });

  describe("logging tool calls", () => {
    it("logs one line per call, without saying who called or what was returned", async () => {
      const client = await connect(
        await signingKey.signToken({ sub: USER_ID }),
      );

      await client.callTool({ name: "list_pantry_items" });

      expect(mocks.log.info.mock.calls).toEqual([
        [
          {
            tool: "list_pantry_items",
            householdId,
            durationMs: expect.any(Number),
            outcome: "ok",
          },
          "mcp: tool call",
        ],
      ]);
      expect(mocks.log.warn).not.toHaveBeenCalled();
      expect(mocks.log.error).not.toHaveBeenCalled();
    });
  });

  describe("an unexpected error in a tool", () => {
    const LISTING_FAILED =
      "Something went wrong in Hyllan. Try again in a moment.";

    // Everything a log line or report could draw on, including the message,
    // stack, cause and non-enumerable properties of any error in it.
    function everythingRecorded() {
      return inspect(
        [
          ...Object.values(mocks.log).map((log) => log.mock.calls),
          mocks.captureException.mock.calls,
        ],
        { depth: null, showHidden: true, maxStringLength: null },
      );
    }

    async function listPantryItems() {
      const client = await connect(
        await signingKey.signToken({ sub: USER_ID }),
      );
      return client.callTool({ name: "list_pantry_items" });
    }

    it("keeps pantry data out of the result, the logs and the report when a query fails", async () => {
      // Reading any item raises an error whose detail quotes its name, as
      // Postgres's own constraint errors do.
      await pglite.exec(`
        ALTER TABLE pantry_items RENAME TO real_pantry_items;
        CREATE FUNCTION fail_reading(name text) RETURNS boolean LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'pantry is unreadable' USING
            ERRCODE = 'XX001',
            DETAIL = 'Failing row contains (' || name || ').';
        END $$;
        CREATE VIEW pantry_items AS
          SELECT * FROM real_pantry_items WHERE fail_reading(name);
      `);
      let result;
      try {
        result = await listPantryItems();
      } finally {
        await pglite.exec(`
          DROP VIEW pantry_items;
          DROP FUNCTION fail_reading;
          ALTER TABLE real_pantry_items RENAME TO pantry_items;
        `);
      }

      expect(result).toMatchObject({
        isError: true,
        content: [{ type: "text", text: LISTING_FAILED }],
      });
      expect(result.structuredContent).toBeUndefined();

      const expectedError = expect.objectContaining({
        message: "pantry is unreadable",
        code: "XX001",
        query: expect.stringMatching(/^select .* where .*\$1/),
        stack: expect.stringContaining("pantry is unreadable"),
      });
      expect(mocks.log.error.mock.calls).toEqual([
        [
          {
            tool: "list_pantry_items",
            householdId,
            durationMs: expect.any(Number),
            outcome: "unexpected",
            err: expectedError,
          },
          "mcp: tool call",
        ],
      ]);
      expect(mocks.log.info).not.toHaveBeenCalled();
      expect(mocks.captureException.mock.calls).toEqual([
        [
          expectedError,
          {
            tags: { tool: "list_pantry_items" },
            extra: {
              code: "XX001",
              query: expect.stringMatching(/^select .* where .*\$1/),
            },
          },
        ],
      ]);

      const recorded = everythingRecorded();
      expect(recorded).toContain("pantry is unreadable");
      for (const leak of ["Rice", "Failing row", "params", USER_ID]) {
        expect(recorded).not.toContain(leak);
        expect(JSON.stringify(result)).not.toContain(leak);
      }
    });

    it("covers output that doesn't match the tool's schema", async () => {
      await pglite.exec(
        `UPDATE pantry_items SET minimum_quantity = 'NaN' WHERE name = 'Rice'`,
      );
      let result;
      try {
        result = await listPantryItems();
      } finally {
        await pglite.exec(
          `UPDATE pantry_items SET minimum_quantity = 1 WHERE name = 'Rice'`,
        );
      }

      expect(result).toMatchObject({
        isError: true,
        content: [{ type: "text", text: LISTING_FAILED }],
      });
      expect(mocks.captureException).toHaveBeenCalledOnce();
    });
  });

  describe("rate limit", () => {
    const RATE_LIMITED = {
      isError: true,
      content: [
        {
          type: "text",
          text: "Too many requests. Nothing was changed. Wait a minute, then try again.",
        },
      ],
    };

    async function connectAs(userId: string) {
      const client = await connect(await signingKey.signToken({ sub: userId }));
      return () => client.callTool({ name: "list_pantry_items" });
    }

    async function useUpLimit(call: () => Promise<{ isError?: boolean }>) {
      for (let i = 0; i < 120; i++) {
        expect((await call()).isError).toBeFalsy();
      }
    }

    it("turns away a household's 121st call within a minute, but no other household's", async () => {
      const call = await connectAs(USER_ID);
      const callFromAnotherApp = await connectAs(USER_ID);
      const callAsOther = await connectAs(OTHER_USER_ID);
      await useUpLimit(call);

      expect(await call()).toMatchObject(RATE_LIMITED);
      expect(await callFromAnotherApp()).toMatchObject(RATE_LIMITED);
      expect((await callAsOther()).isError).toBeFalsy();
    });

    it("counts any minute, not just whole ones", async () => {
      const call = await connectAs(USER_ID);
      await call();
      advanceClock(50_000);
      for (let i = 0; i < 119; i++) {
        await call();
      }

      advanceClock(11_000);

      // Only the very first call is more than a minute old.
      expect((await call()).isError).toBeFalsy();
      expect(await call()).toMatchObject(RATE_LIMITED);
    });

    it("lets a household back in after a minute, even if it kept trying", async () => {
      const call = await connectAs(USER_ID);
      await useUpLimit(call);
      advanceClock(30_000);
      expect(await call()).toMatchObject(RATE_LIMITED);

      advanceClock(31_000);

      expect((await call()).isError).toBeFalsy();
    });

    it("doesn't count connecting or listing tools", async () => {
      const token = await signingKey.signToken({ sub: USER_ID });
      for (let i = 0; i < 121; i++) {
        expect((await postToken(token)).status).toBe(200);
      }

      const call = await connectAs(USER_ID);

      expect((await call()).isError).toBeFalsy();
    });

    it("logs one warning per household per minute", async () => {
      const call = await connectAs(USER_ID);
      const callAsOther = await connectAs(OTHER_USER_ID);
      await useUpLimit(call);
      await useUpLimit(callAsOther);
      mocks.log.info.mockClear();
      const warning = (id: string) => [
        { tool: "list_pantry_items", householdId: id },
        "mcp: rate limit exceeded",
      ];

      await call();
      await call();
      await callAsOther();
      await callAsOther();

      expect(mocks.log.warn.mock.calls).toEqual([
        warning(householdId),
        warning(otherHouseholdId),
      ]);
      expect(mocks.log.info).not.toHaveBeenCalled();
      expect(mocks.log.error).not.toHaveBeenCalled();

      advanceClock(61_000);
      await useUpLimit(call);
      await call();

      expect(mocks.log.warn).toHaveBeenCalledTimes(3);
    });
  });

  describe("requests the SDK rejects", () => {
    async function send(body: string, contentType?: string) {
      const token = await signingKey.signToken({ sub: USER_ID });
      return post(`Bearer ${token}`, body, contentType);
    }

    it("are logged as warnings", async () => {
      expect((await send("{}", "text/plain")).status).toBe(415);

      expect(mocks.log.warn.mock.calls).toEqual([
        [
          {
            householdId,
            reason:
              "Unsupported Media Type: Content-Type must be application/json",
          },
          "mcp: SDK error",
        ],
      ]);
    });

    it("are logged without quoting a body that isn't valid JSON", async () => {
      expect((await send('{"name": Rice}')).status).toBe(400);

      expect(mocks.log.warn.mock.calls).toEqual([
        [{ householdId, reason: "Invalid JSON" }, "mcp: SDK error"],
      ]);
    });

    it("are logged without quoting an unexpected message", async () => {
      await send('{"jsonrpc":"2.0","id":9,"result":{"name":"Rice"}}');

      expect(mocks.log.warn.mock.calls).toEqual([
        [
          {
            householdId,
            reason: "Received a response for an unknown message ID:",
          },
          "mcp: SDK error",
        ],
      ]);
    });
  });

  it("keeps no session: a token works without connecting first", async () => {
    const response = await postToken(
      await signingKey.signToken({ sub: USER_ID }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("mcp-session-id")).toBeNull();
  });

  describe("protected resource metadata", () => {
    it("names the full /mcp URL and the public auth address", async () => {
      vi.stubEnv("GOTRUE_API_EXTERNAL_URL", "https://auth.example.com");

      const response = getMetadata();

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        resource: "https://app.example.com/mcp",
        authorization_servers: ["https://auth.example.com"],
      });
    });
  });

  describe("turning a request away with 401", () => {
    async function expectRejected(
      response: Response,
      level: "debug" | "info",
      reason: string,
    ) {
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toMatch(/^Bearer /);
      expect(response.headers.get("www-authenticate")).toContain(
        'resource_metadata="https://app.example.com/.well-known/oauth-protected-resource/mcp"',
      );
      const calls = Object.entries(mocks.log).flatMap(([name, log]) =>
        log.mock.calls.map(([fields]) => [name, fields]),
      );
      expect(calls).toEqual([[level, { reason }]]);
      expect(mocks.captureException).not.toHaveBeenCalled();
    }

    it.each([
      ["no Authorization header", undefined],
      ["another scheme", "Basic dXNlcjpwYXNz"],
    ])("%s", async (_, authorization) => {
      await expectRejected(await post(authorization), "debug", "missing-token");
      expect(fetchKeys).not.toHaveBeenCalled();
    });

    it("an expired token", async () => {
      const token = await signingKey.signToken({
        sub: USER_ID,
        exp: Math.floor(Date.now() / 1000) - 1,
      });

      await expectRejected(await postToken(token), "debug", "expired-token");
      expectNothingLoggedAbout(token);
    });

    it("a token that never expires", async () => {
      const token = await signingKey.signToken({
        sub: USER_ID,
        exp: undefined,
      });

      await expectRejected(await postToken(token), "info", "invalid-claims");
    });

    it("a token whose subject isn't a user ID", async () => {
      const token = await signingKey.signToken({ sub: "not-a-user-id" });

      await expectRejected(await postToken(token), "info", "invalid-claims");
    });

    it("a token signed by someone else under a known key ID", async () => {
      const impostor = await createSigningKey("key-1");
      const token = await impostor.signToken({ sub: USER_ID });

      await expectRejected(await postToken(token), "info", "bad-signature");
      expectNothingLoggedAbout(token);
    });

    it("a website session token, which has no client_id", async () => {
      const token = await signingKey.signToken({
        sub: USER_ID,
        client_id: undefined,
      });

      await expectRejected(await postToken(token), "info", "missing-client-id");
      expectNothingLoggedAbout(token);
    });

    it("a valid token whose account was deleted", async () => {
      const token = await signingKey.signToken({
        sub: "99999999-9999-9999-9999-999999999999",
      });

      await expectRejected(await postToken(token), "info", "account-deleted");
      expectNothingLoggedAbout(token);
    });

    it("text that isn't a token, without asking GoTrue", async () => {
      await expectRejected(
        await postToken("not-a-token"),
        "info",
        "malformed-token",
      );
      expect(fetchKeys).not.toHaveBeenCalled();
    });

    it("a token that isn't ES256, without asking GoTrue", async () => {
      const token = mintAccessToken("secret", {
        id: USER_ID,
        email: "a@example.com",
      });

      await expectRejected(await postToken(token), "info", "wrong-algorithm");
      expect(fetchKeys).not.toHaveBeenCalled();
      expectNothingLoggedAbout(token);
    });

    it("a token without a key ID, without asking GoTrue", async () => {
      const token = await signingKey.signToken({ sub: USER_ID }, {});

      await expectRejected(await postToken(token), "info", "missing-key-id");
      expect(fetchKeys).not.toHaveBeenCalled();
      expectNothingLoggedAbout(token);
    });

    it("a token with an unknown key ID", async () => {
      const stranger = await createSigningKey("stranger");
      const token = await stranger.signToken({ sub: USER_ID });

      await expectRejected(await postToken(token), "info", "unknown-key-id");
      expectNothingLoggedAbout(token);
    });
  });

  describe("GoTrue's keys", () => {
    it("are fetched once for many tokens", async () => {
      const token = await signingKey.signToken({ sub: USER_ID });

      await Promise.all([postToken(token), postToken(token)]);
      await postToken(token);

      expect(fetchKeys).toHaveBeenCalledOnce();
      expect(String(fetchKeys.mock.calls[0][0])).toBe(KEYS_URL);
    });

    it("are refreshed at most once a minute for unknown key IDs", async () => {
      const stranger = await createSigningKey("stranger");
      const strangerToken = await stranger.signToken({ sub: USER_ID });
      await postToken(await signingKey.signToken({ sub: USER_ID }));

      for (let i = 0; i < 5; i++) {
        expect((await postToken(strangerToken)).status).toBe(401);
      }
      expect(fetchKeys).toHaveBeenCalledTimes(1);

      advanceClock(61_000);
      for (let i = 0; i < 5; i++) {
        expect((await postToken(strangerToken)).status).toBe(401);
      }
      expect(fetchKeys).toHaveBeenCalledTimes(2);
    });

    it("pick up a rotated key", async () => {
      await postToken(await signingKey.signToken({ sub: USER_ID }));
      const rotated = await createSigningKey("key-2");
      fetchKeys.mockImplementation(async () =>
        Response.json({ keys: [signingKey.publicJwk, rotated.publicJwk] }),
      );

      advanceClock(61_000);
      const token = await rotated.signToken({ sub: USER_ID });

      expect((await postToken(token)).status).toBe(200);
    });

    it("stop working soon after GoTrue withdraws them", async () => {
      await postToken(await signingKey.signToken({ sub: USER_ID }));
      fetchKeys.mockImplementation(async () => Response.json({ keys: [] }));

      advanceClock(11 * 60_000);
      const token = await signingKey.signToken({ sub: USER_ID });

      expect((await postToken(token)).status).toBe(401);
    });
  });

  describe("answering 503 when the fault is Hyllan's", () => {
    async function expectUnavailable(response: Response, reason: string) {
      expect(response.status).toBe(503);
      expect(response.headers.get("www-authenticate")).toBeNull();
      expect(mocks.captureException).toHaveBeenCalledOnce();
      expect(mocks.log.error.mock.calls.map(([fields]) => fields)).toEqual([
        { reason },
      ]);
    }

    it.each([
      [
        "is unreachable",
        async () => Promise.reject(new TypeError("fetch failed")),
      ],
      [
        "answers with an error",
        async () => new Response(null, { status: 500 }),
      ],
      ["answers with something else", async () => new Response("<html>")],
    ])("GoTrue %s", async (_, answer) => {
      fetchKeys.mockImplementation(answer);
      const token = await signingKey.signToken({ sub: USER_ID });

      await expectUnavailable(await postToken(token), "keys-unavailable");
      expectNothingLoggedAbout(token);
    });

    it("doesn't ask or report again for every token while GoTrue is down, but recovers", async () => {
      fetchKeys.mockRejectedValue(new TypeError("fetch failed"));
      const token = await signingKey.signToken({ sub: USER_ID });

      for (let i = 0; i < 5; i++) {
        expect((await postToken(token)).status).toBe(503);
      }
      expect(fetchKeys).toHaveBeenCalledOnce();
      expect(mocks.captureException).toHaveBeenCalledOnce();

      fetchKeys.mockImplementation(async () =>
        Response.json({ keys: [signingKey.publicJwk] }),
      );
      advanceClock(6_000);
      expect((await postToken(token)).status).toBe(200);
    });

    it("an unknown key ID can't be looked up, while known keys keep working", async () => {
      const token = await signingKey.signToken({ sub: USER_ID });
      await postToken(token);
      const stranger = await createSigningKey("stranger");
      const strangerToken = await stranger.signToken({ sub: USER_ID });
      fetchKeys.mockRejectedValue(new TypeError("fetch failed"));
      advanceClock(61_000);

      await expectUnavailable(
        await postToken(strangerToken),
        "keys-unavailable",
      );
      expect((await postToken(token)).status).toBe(200);
    });

    it("the database is down", async () => {
      const closed = new PGlite();
      mocks.db = drizzle(closed, { schema });
      await closed.close();
      const token = await signingKey.signToken({ sub: USER_ID });

      await expectUnavailable(await postToken(token), "database-unavailable");
      expectNothingLoggedAbout(token);
      // Drizzle's own message quotes the query's values.
      expect(String(mocks.captureException.mock.calls[0][0])).not.toContain(
        USER_ID,
      );
    });
  });
});
