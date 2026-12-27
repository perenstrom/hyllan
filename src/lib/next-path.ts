// Where to go after login or signup, from an untrusted `next` parameter:
// a path within the app, or the home page for anything else.
export function nextPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) {
    return "/";
  }

  const base = "http://app.invalid";
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return "/";
  }
  // Checked after parsing, which drops tabs and resolves dot segments: a
  // path starting with two slashes would lead to another site.
  if (url.origin !== base || url.pathname.startsWith("//")) {
    return "/";
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

export function withNextPath(path: string, next: string): string {
  return next === "/" ? path : `${path}?${new URLSearchParams({ next })}`;
}
