import {
  isAuthSessionMissingError,
  type AuthError,
  type AuthOAuthServerApi,
} from "@supabase/supabase-js";
import { redirect } from "next/navigation";

import { requireSessionClaims } from "@/lib/auth";
import { withNextPath } from "@/lib/next-path";

type Result<T> = { data: T; error: null } | { data: null; error: AuthError };

// Runs one GoTrue call on a chat app's request for access, as the signed-in
// person. Returns undefined if the request can no longer be decided on.
export async function callPendingAuthorization<T>(
  authorizationId: unknown,
  call: (
    oauth: AuthOAuthServerApi,
    authorizationId: string,
  ) => Promise<Result<T>>,
): Promise<T | undefined> {
  // The Supabase client puts the ID in a URL path as is, so anything but the
  // letters and digits GoTrue generates could reach another endpoint.
  if (
    typeof authorizationId !== "string" ||
    !/^[a-z0-9]+$/i.test(authorizationId)
  ) {
    return undefined;
  }

  const next = `/oauth/consent?authorization_id=${authorizationId}`;
  const { supabase } = await requireSessionClaims({ next });
  const { data, error } = await call(supabase.auth.oauth, authorizationId);
  if (!error) {
    return data;
  }

  // The session or account is gone, though its token still looks valid here.
  if (isAuthSessionMissingError(error) || error.code === "user_not_found") {
    redirect(withNextPath("/login", next));
  }
  if (isNoLongerPending(error)) {
    return undefined;
  }
  throw error;
}

// GoTrue answers "not found" for a request that has expired or belongs to
// someone else, and "validation failed" for one already decided.
function isNoLongerPending(error: AuthError): boolean {
  return (
    error.code === "oauth_authorization_not_found" ||
    error.code === "validation_failed"
  );
}
