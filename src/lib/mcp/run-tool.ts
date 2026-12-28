import type { CallToolResult } from "@modelcontextprotocol/server";
import * as Sentry from "@sentry/nextjs";
import type { z } from "zod";

import { withoutQueryValues } from "@/lib/db-errors";
import { logger } from "@/lib/logger";
import { allowToolCall } from "./rate-limit";

const UNEXPECTED_ERROR = {
  read: "Something went wrong in Hyllan. Try again in a moment.",
  write:
    "Something went wrong in Hyllan. The change may or may not have been saved. Check list_pantry_items before trying again.",
};
const RATE_LIMITED =
  "Too many requests. Nothing was changed. Wait a minute, then try again.";

interface ToolCall<Output extends Record<string, unknown>> {
  tool: string;
  kind: "read" | "write";
  householdId: string;
  outputSchema: z.ZodType<Output>;
}

// An error the chat app can act on. Its message is sent to the chat app, and
// only its outcome is logged, since the message can quote pantry data.
export class ExpectedToolError extends Error {
  constructor(
    public readonly outcome: string,
    message: string,
  ) {
    super(message);
  }
}

function errorResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

// Every tool runs through here, which enforces the rate limit, logs the call,
// reports unexpected errors and decides what the chat app sees. The SDK would
// otherwise send it the raw message of anything thrown (ADR 0010).
export async function runTool<Output extends Record<string, unknown>>(
  { tool, kind, householdId, outputSchema }: ToolCall<Output>,
  run: () => Promise<Output>,
): Promise<CallToolResult> {
  if (!allowToolCall(householdId, tool)) {
    return errorResult(RATE_LIMITED);
  }

  const startedAt = performance.now();
  const logFields = (outcome: string) => ({
    tool,
    householdId,
    durationMs: Math.round(performance.now() - startedAt),
    outcome,
  });

  try {
    // The SDK checks the output too, but only after this wrapper is done.
    const output = outputSchema.parse(await run());
    logger.info(logFields("ok"), "mcp: tool call");
    return {
      content: [{ type: "text", text: JSON.stringify(output) }],
      structuredContent: output,
    };
  } catch (error) {
    if (error instanceof ExpectedToolError) {
      logger.info(logFields(error.outcome), "mcp: tool call");
      return errorResult(error.message);
    }

    const err = withoutQueryValues(error);
    logger.error({ ...logFields("unexpected"), err }, "mcp: tool call");
    Sentry.captureException(err, {
      tags: { tool },
      extra: { code: err.code, query: err.query },
    });
    return errorResult(UNEXPECTED_ERROR[kind]);
  }
}
