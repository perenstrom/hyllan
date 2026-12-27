import {
  bearerAuthChallengeResponse,
  OAuthError,
  OAuthErrorCode,
} from "@modelcontextprotocol/server";
import * as Sentry from "@sentry/nextjs";
import { DrizzleQueryError } from "drizzle-orm";
import { errors, jwtVerify, type JWTPayload } from "jose";
import { z } from "zod";

import { db } from "@/db/client";
import { getHouseholdForUser } from "@/lib/household";
import { logger } from "@/lib/logger";
import {
  getGoTrueKey,
  KeysUnavailableError,
  MissingKeyIdError,
} from "./gotrue-keys";
import { protectedResourceMetadataUrl } from "./urls";

type RejectionReason =
  | "missing-token"
  | "expired-token"
  | "malformed-token"
  | "wrong-algorithm"
  | "missing-key-id"
  | "unknown-key-id"
  | "bad-signature"
  | "missing-client-id"
  | "invalid-claims"
  | "account-deleted";

// Chat apps hit these two in normal use (first contact, hourly expiry).
const ROUTINE_REASONS: readonly RejectionReason[] = [
  "missing-token",
  "expired-token",
];

// Only the reason is ever logged, never any part of the token (ADR 0009).
function reject(reason: RejectionReason): Response {
  const level = ROUTINE_REASONS.includes(reason) ? "debug" : "info";
  logger[level]({ reason }, "mcp: token rejected");

  return bearerAuthChallengeResponse(
    new OAuthError(
      OAuthErrorCode.InvalidToken,
      "Missing, expired or invalid access token",
    ),
    { resourceMetadataUrl: protectedResourceMetadataUrl() },
  );
}

// Not a 401: that could make chat apps ask people to log in again when the
// fault is Hyllan's (ADR 0009).
function unavailable(): Response {
  return Response.json({ error: "temporarily_unavailable" }, { status: 503 });
}

function rejectionReason(error: unknown): RejectionReason | undefined {
  if (error instanceof MissingKeyIdError) {
    return "missing-key-id";
  }
  if (error instanceof errors.JWTExpired) {
    return "expired-token";
  }
  if (error instanceof errors.JOSEAlgNotAllowed) {
    return "wrong-algorithm";
  }
  if (error instanceof errors.JWKSNoMatchingKey) {
    return "unknown-key-id";
  }
  if (error instanceof errors.JWSSignatureVerificationFailed) {
    return "bad-signature";
  }
  if (error instanceof errors.JWTClaimValidationFailed) {
    return error.claim === "client_id" ? "missing-client-id" : "invalid-claims";
  }
  if (error instanceof errors.JOSEError) {
    return "malformed-token";
  }
  return undefined;
}

// Checks the request's bearer token and resolves the household it acts
// for, or returns the response to turn the request away with. See ADR 0009
// for the rules.
export async function authenticate(
  request: Request,
): Promise<{ householdId: string } | Response> {
  const token = request.headers
    .get("authorization")
    ?.match(/^Bearer +(\S+)$/i)?.[1];
  if (!token) {
    return reject("missing-token");
  }

  let claims: JWTPayload;
  try {
    // The algorithm is checked before getGoTrueKey is called, so a token
    // of another kind never leads to a request to GoTrue. client_id is
    // what tells a chat app's token from a website session's.
    const { payload } = await jwtVerify(token, getGoTrueKey, {
      algorithms: ["ES256"],
      requiredClaims: ["exp", "sub", "client_id"],
    });
    claims = payload;
    // Postgres would quote anything else back in its error message, and so
    // put part of the token in the error report.
    if (!z.guid().safeParse(claims.sub).success) {
      return reject("invalid-claims");
    }
  } catch (error) {
    if (error instanceof KeysUnavailableError) {
      return unavailable();
    }
    const reason = rejectionReason(error);
    if (!reason) {
      throw error;
    }
    return reject(reason);
  }

  let household;
  try {
    household = await getHouseholdForUser(db, claims.sub!);
  } catch (error) {
    logger.error({ reason: "database-unavailable" }, "mcp: token check failed");
    // Drizzle's wrapper quotes the query's values in its message; the
    // Postgres error underneath doesn't.
    Sentry.captureException(
      error instanceof DrizzleQueryError ? error.cause : error,
    );
    return unavailable();
  }
  // Deleting an account deletes its household with it (ADR 0002).
  if (!household) {
    return reject("account-deleted");
  }

  return { householdId: household.id };
}
