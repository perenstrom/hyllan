"use client";

import { useActionState } from "react";

import { disconnectChatApps } from "./disconnect-chat-apps";

export function DisconnectChatAppsForm() {
  const [state, formAction, pending] = useActionState(
    disconnectChatApps,
    undefined,
  );

  return (
    <form action={formAction} className="flex flex-col gap-3">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Disconnecting removes every chat app at once. An app may keep its access
        for up to an hour afterwards.
      </p>
      <button
        type="submit"
        disabled={pending}
        className="w-full rounded border border-red-300 px-4 py-2 text-sm font-medium text-red-600 disabled:opacity-50 dark:border-red-900 dark:text-red-500"
      >
        {pending ? "Disconnecting…" : "Disconnect all chat apps"}
      </button>
      {state?.disconnected && (
        <p className="text-sm text-green-600">All chat apps disconnected.</p>
      )}
    </form>
  );
}
