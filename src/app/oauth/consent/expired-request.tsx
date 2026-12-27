export function ExpiredRequest() {
  return (
    <>
      <h1 className="text-xl font-semibold text-black dark:text-zinc-50">
        This request has expired
      </h1>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Go back to your chat app and start again from there.
      </p>
    </>
  );
}
