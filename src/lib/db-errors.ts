import { DrizzleQueryError } from "drizzle-orm";

// Shared by pantry-items.ts and locations.ts — each catches a
// unique-constraint violation from its own insert/update to report a
// friendly "name already taken" error instead of a raw DB exception.
const UNIQUE_VIOLATION_CODE = "23505";

function hasCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}

// Drizzle wraps the driver's error (which carries Postgres's error code) in
// a DrizzleQueryError, exposing the original as `.cause` — check both so
// this works whether the caller passed the wrapper or the raw error.
export function isUniqueViolation(error: unknown): boolean {
  return (
    hasCode(error, UNIQUE_VIOLATION_CODE) ||
    (typeof error === "object" &&
      error !== null &&
      "cause" in error &&
      hasCode(error.cause, UNIQUE_VIOLATION_CODE))
  );
}

type SafeError = Error & { code?: string; query?: string };

// A copy of an error that is safe to log or report. Drizzle's own message
// quotes the query's values, and Postgres's `detail` can quote a whole row,
// so only the underlying error's name, message, code and stack are kept, plus
// the SQL with its placeholders.
export function withoutQueryValues(error: unknown): SafeError {
  const isQueryError = error instanceof DrizzleQueryError;
  const source = isQueryError ? error.cause : error;

  const message =
    source instanceof Error ? source.message : "Unknown error (no Error given)";
  const safe: SafeError = new Error(message);
  if (source instanceof Error) {
    safe.name = source.name;
    safe.stack = source.stack;
    if ("code" in source && typeof source.code === "string") {
      safe.code = source.code;
    }
  }
  if (isQueryError) {
    safe.query = error.query;
  }
  return safe;
}
