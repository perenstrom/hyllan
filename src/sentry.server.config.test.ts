// @vitest-environment node
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import * as Sentry from "@sentry/nextjs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// Uses the real SDK and a stand-in GlitchTip, because it's the SDK itself
// that copies request headers onto reports.
let glitchTip: Server;
const received: string[] = [];

beforeAll(async () => {
  glitchTip = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) {
      body += chunk;
    }
    received.push(body);
    response.end("{}");
  });
  await new Promise<void>((resolve) =>
    glitchTip.listen(0, "127.0.0.1", resolve),
  );
  const { port } = glitchTip.address() as AddressInfo;
  vi.stubEnv("GLITCHTIP_DSN", `http://public@127.0.0.1:${port}/1`);
  await import("./sentry.server.config");
});

afterAll(async () => {
  await Sentry.close();
  glitchTip.closeAllConnections();
  glitchTip.close();
  vi.unstubAllEnvs();
});

function takeReports() {
  return received
    .splice(0)
    .flatMap((body) => body.split("\n"))
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((item) => item.exception);
}

it("leaves the bearer token out of error reports", async () => {
  await Sentry.withIsolationScope(async (scope) => {
    scope.setSDKProcessingMetadata({
      normalizedRequest: {
        method: "POST",
        url: "https://app.example.com/mcp",
        headers: {
          authorization: "Bearer lower-case-token",
          Authorization: "Bearer upper-case-token",
          "user-agent": "test-chat-app",
        },
      },
    });
    Sentry.captureException(new Error("database down"));
  });
  await Sentry.flush(2000);

  const reports = takeReports();
  expect(reports).toHaveLength(1);
  expect(reports[0].request.headers).toEqual({
    "user-agent": "test-chat-app",
  });
});

it.each([
  ["leaves out", "/mcp", undefined],
  ["keeps", "/other", '{"name":"Rice"}'],
])("%s the request body in reports from %s", async (_, path, data) => {
  await Sentry.withIsolationScope(async (scope) => {
    scope.setSDKProcessingMetadata({
      normalizedRequest: {
        method: "POST",
        url: `https://app.example.com${path}`,
        data: '{"name":"Rice"}',
      },
    });
    Sentry.captureException(new Error("database down"));
  });
  await Sentry.flush(2000);

  const reports = takeReports();
  expect(reports).toHaveLength(1);
  expect(reports[0].request.data).toBe(data);
});
