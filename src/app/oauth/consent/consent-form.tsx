"use client";

import { useActionState } from "react";

import { decideAuthorization } from "./actions";
import { ExpiredRequest } from "./expired-request";

type Props = {
  authorizationId: string;
  email: string;
  // Where the chat app gets its answer: the only thing that tells one app
  // from another, since they all share one client (ADR 0009).
  returnHost: string;
};

export function ConsentForm({ authorizationId, email, returnHost }: Props) {
  const [state, formAction, pending] = useActionState(
    decideAuthorization,
    undefined,
  );

  if (state?.expired) {
    return <ExpiredRequest />;
  }

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <h1 className="text-xl font-semibold text-black dark:text-zinc-50">
        Connect a chat app?
      </h1>

      <div className="flex flex-col gap-3 text-sm text-zinc-600 dark:text-zinc-400">
        <p>
          A chat app at <Strong>{returnHost}</Strong> wants to use your Hyllan
          account, <Strong>{email}</Strong>.
        </p>
        <p>
          It will be able to see and change what&apos;s in your pantry. It acts
          as you, so its access isn&apos;t limited to your pantry.
        </p>
        <p>
          Only approve this if you just started it yourself. Chat apps you
          connect later may not ask again.
        </p>
      </div>

      <input type="hidden" name="authorization_id" value={authorizationId} />

      <div className="grid grid-cols-2 gap-3">
        <button
          type="submit"
          name="decision"
          value="deny"
          disabled={pending}
          className="rounded border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-700 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300"
        >
          Deny
        </button>
        <button
          type="submit"
          name="decision"
          value="approve"
          disabled={pending}
          className="rounded bg-black px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-50 dark:text-black"
        >
          Approve
        </button>
      </div>
    </form>
  );
}

function Strong({ children }: { children: string }) {
  return (
    <strong className="font-medium break-words text-black dark:text-zinc-50">
      {children}
    </strong>
  );
}
