import * as Sentry from "@sentry/nextjs";

// GLITCHTIP_DSN is unset in local dev/CI — Sentry.init() with an empty dsn
// is a documented no-op (SDK stays inert, no events sent), so this is safe
// to run unconditionally.
Sentry.init({
  dsn: process.env.GLITCHTIP_DSN,
  // GlitchTip doesn't support session tracking/replay (self-hosted
  // deployment doc), so tracing/replay integrations are intentionally not
  // configured here — error reporting only.
  tracesSampleRate: 0,
  // The SDK copies the request's headers onto every report and only drops
  // cookies itself, so /mcp's bearer tokens would be sent along (ADR 0009).
  beforeSend(event) {
    const headers = event.request?.headers ?? {};
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === "authorization") {
        delete headers[name];
      }
    }
    // It adds the request's body too, which for a tool call holds the names
    // and amounts the chat app sent (ADR 0010).
    const url = URL.parse(event.request?.url ?? "", "http://localhost");
    if (event.request && url?.pathname === "/mcp") {
      delete event.request.data;
    }
    return event;
  },
});
