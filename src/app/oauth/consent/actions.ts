"use server";

import { redirect } from "next/navigation";

import { callPendingAuthorization } from "./authorization";

export type DecisionState = { expired: true } | undefined;

export async function decideAuthorization(
  _prevState: DecisionState,
  formData: FormData,
): Promise<DecisionState> {
  const approved = formData.get("decision") === "approve";
  const decided = await callPendingAuthorization(
    formData.get("authorization_id"),
    (oauth, id) =>
      approved ? oauth.approveAuthorization(id) : oauth.denyAuthorization(id),
  );
  if (!decided) {
    return { expired: true };
  }

  redirect(decided.redirect_url);
}
