import { logger } from "@/lib/logger";

// A safety limit against a looping chat app, not a quota (ADR 0010).
const MAX_CALLS = 120;
const WINDOW_MS = 60_000;

// In this process's memory, so it resets on deploy.
const recentCalls = new Map<string, number[]>();
const lastWarnings = new Map<string, number>();

// Counts a tool call towards its household's limit, or returns false if the
// limit is already reached. Refused calls aren't counted, so a chat app that
// keeps trying isn't locked out for longer.
export function allowToolCall(householdId: string, tool: string): boolean {
  const now = Date.now();
  const isRecent = (at: number) => now - at < WINDOW_MS;

  const calls = (recentCalls.get(householdId) ?? []).filter(isRecent);
  recentCalls.set(householdId, calls);
  if (calls.length < MAX_CALLS) {
    calls.push(now);
    return true;
  }

  const lastWarning = lastWarnings.get(householdId);
  if (lastWarning === undefined || !isRecent(lastWarning)) {
    lastWarnings.set(householdId, now);
    logger.warn({ tool, householdId }, "mcp: rate limit exceeded");
  }
  return false;
}
