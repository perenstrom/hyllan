import * as Sentry from "@sentry/nextjs";
import {
  createLocalJWKSet,
  errors,
  type FlattenedJWSInput,
  type JWSHeaderParameters,
} from "jose";

import { logger } from "@/lib/logger";
import { goTrueKeysUrl } from "./urls";

// How often a key ID we don't know may trigger a refresh (ADR 0009).
const UNKNOWN_KEY_REFRESH_MS = 60_000;
// Fetch again after this long regardless, so a withdrawn key stops working.
const MAX_AGE_MS = 10 * 60_000;
// Without usable keys every request needs a fetch, so while GoTrue is down
// failures are remembered briefly rather than retried per request.
const RETRY_AFTER_FAILURE_MS = 5_000;
const FETCH_TIMEOUT_MS = 5_000;

export class MissingKeyIdError extends Error {}
export class KeysUnavailableError extends Error {}

type KeySet = ReturnType<typeof createLocalJWKSet>;

// jose's own createRemoteJWKSet isn't used because it only spaces out
// refreshes that succeed: with GoTrue down, each junk token would trigger
// another request.
let keys: { find: KeySet; fetchedAt: number } | undefined;
let lastAttempt: { at: number; error?: KeysUnavailableError } | undefined;
let pending: Promise<void> | undefined;

async function fetchKeys(): Promise<void> {
  const at = Date.now();
  try {
    const response = await fetch(goTrueKeysUrl(), {
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`GoTrue answered ${response.status}`);
    }
    keys = { find: createLocalJWKSet(await response.json()), fetchedAt: at };
    lastAttempt = { at };
  } catch (cause) {
    const error = new KeysUnavailableError("Couldn't fetch GoTrue's keys", {
      cause,
    });
    lastAttempt = { at, error };
    // Reported here, once per attempt, rather than for each request that
    // is turned away because of it.
    logger.error({ reason: "keys-unavailable" }, "mcp: token check failed");
    Sentry.captureException(error);
    throw error;
  }
}

// Does nothing if the last attempt was within `minIntervalMs`, other than
// repeating its error if it failed. Concurrent callers share one fetch.
async function refreshKeys(minIntervalMs: number): Promise<void> {
  if (!pending) {
    if (lastAttempt && Date.now() - lastAttempt.at < minIntervalMs) {
      if (lastAttempt.error) {
        throw lastAttempt.error;
      }
      return;
    }
    pending = fetchKeys().finally(() => {
      pending = undefined;
    });
  }
  await pending;
}

// Key lookup for jose's jwtVerify.
export async function getGoTrueKey(
  header: JWSHeaderParameters,
  token: FlattenedJWSInput,
) {
  if (!header.kid) {
    throw new MissingKeyIdError();
  }
  if (!keys || Date.now() - keys.fetchedAt >= MAX_AGE_MS) {
    await refreshKeys(RETRY_AFTER_FAILURE_MS);
  }
  try {
    return await keys!.find(header, token);
  } catch (error) {
    if (!(error instanceof errors.JWKSNoMatchingKey)) {
      throw error;
    }
    await refreshKeys(UNKNOWN_KEY_REFRESH_MS);
    return keys!.find(header, token);
  }
}
