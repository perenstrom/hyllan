import { redirect } from "next/navigation";

import { callPendingAuthorization } from "./authorization";
import { ConsentForm } from "./consent-form";
import { ExpiredRequest } from "./expired-request";

type Props = {
  searchParams: Promise<{ authorization_id?: string | string[] }>;
};

// Where GoTrue sends someone who is connecting a chat app (ADR 0009). The
// scopes the app asked for aren't shown, since Hyllan ignores them.
export default async function ConsentPage({ searchParams }: Props) {
  const { authorization_id } = await searchParams;
  const authorization = await callPendingAuthorization(
    authorization_id,
    (oauth, id) => oauth.getAuthorizationDetails(id),
  );

  // Approved before, so GoTrue has already said yes on the person's behalf.
  if (authorization && "redirect_url" in authorization) {
    redirect(authorization.redirect_url);
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center bg-zinc-50 px-6 dark:bg-black">
      <main className="flex w-full max-w-sm flex-col gap-4 rounded-lg border border-zinc-200 p-6 dark:border-zinc-800">
        {authorization ? (
          <ConsentForm
            authorizationId={authorization.authorization_id}
            email={authorization.user.email}
            returnHost={new URL(authorization.redirect_uri).host}
          />
        ) : (
          <ExpiredRequest />
        )}
      </main>
    </div>
  );
}
