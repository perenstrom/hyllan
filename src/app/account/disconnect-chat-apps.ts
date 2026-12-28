"use server";

import { redirectIfSessionGone, requireSessionClaims } from "@/lib/auth";
import { OAUTH_CLIENT_ID } from "@/lib/mcp/oauth-client";

export type DisconnectState = { disconnected: true } | undefined;

export async function disconnectChatApps(): Promise<DisconnectState> {
  const next = "/account";
  const { supabase } = await requireSessionClaims({ next });
  const { error } = await supabase.auth.oauth.revokeGrant({
    clientId: OAUTH_CLIENT_ID,
  });

  // GoTrue answers "consent not found" when nothing was connected.
  if (!error || error.code === "oauth_consent_not_found") {
    return { disconnected: true };
  }
  redirectIfSessionGone(error, next);
  throw error;
}
