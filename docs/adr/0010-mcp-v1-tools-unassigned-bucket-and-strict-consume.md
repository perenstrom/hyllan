# The v1 MCP tools ignore Locations, and consuming too much is rejected rather than floored

The planned MCP server (not built yet; auth is in [ADR 0009](0009-mcp-auth-via-gotrue-oauth-shared-client.md)) exposes four tools: `list_pantry_items`, `list_items_to_restock`, `add_pantry_item_quantity` and `consume_pantry_item_quantity`. They call the existing household-scoped functions in `src/lib` directly. There is no separate domain or service namespace, because those functions already take an explicit `householdId` and enforce the domain rules.

Tools address a pantry item by name, case-insensitively, since a chat client has a name and not an internal id. Consuming more than is available fails with an error that states the available amount, unlike every other removal in the app, which floors at zero: a chat client told "done" after a silent floor would report something untrue to the household. An unknown name on consume is also an error. Adding keeps the rules of [ADR 0001](0001-pantry-item-name-uniqueness.md): an unknown name creates the item, and a unit mismatch is rejected.

Add and consume only touch the unassigned bucket ([ADR 0005](0005-pantry-item-quantity-split-across-locations.md)), and listings show an item's total with no Location breakdown. The consequence is that consume can fail while the app shows plenty in stock, so its error says that some of it may be assigned to a Location. Targeting a Location, and how a client would discover Location names, is deferred design work.

Contract details:

- Listings return `name`, `quantity`, `unit`, `minimumQuantity` (nullable) and a precomputed `status`, without internal ids. Neither listing takes input. Add and consume return the updated item in the same shape.
- `list_items_to_restock` returns both Low stock and Out of stock items, so that "what do I need to buy?" doesn't miss what has run out. Empty items are left out, since the household doesn't restock them. The two stay separate values in `status`, and the list keeps the same order as `list_pantry_items`. It was first named `list_low_stock_items`, which would contradict the glossary's Low stock.
- `amount` is always the input change, and `quantity` is always an item's total. Both are JSON numbers.
- `unit` on add is optional and defaults to `count`. New items get no minimum quantity.
- Errors are `isError: true` with plain text mirroring the app's own copy, and no machine-readable code.
- Each household gets 120 tool calls per minute, shared by all four tools and every connected chat app. This is a safety limit against a looping client, not a quota; it is set high enough for a chat client to add a whole pantry item by item. The count lives in the app process's memory, so it resets on deploy and would need rethinking if Hyllan ever ran several app processes. The number is fixed in code.
- A call over the limit gets a normal tool error saying that nothing was changed and to try again in a minute, not an HTTP 429, which the MCP SDK's client turns into a generic transport error.
- A repeated add or consume counts twice. Both are marked as not idempotent, and their descriptions tell the client to check `list_pantry_items` before repeating a call whose outcome is unclear. Request IDs were rejected because they need storage and rely on the model reusing the same one, and ignoring identical calls close together was rejected because it would drop real repeats.

## Logging and unexpected errors

The MCP SDK catches anything a tool throws and sends the raw message to the chat client, so Next.js's `onRequestError` hook never sees it. For a failed query, Drizzle's message includes the SQL values, such as item names. One wrapper around all four tools therefore handles logging, error reporting and the text the client sees:

- An unexpected error returns a fixed text, never the real message. For add and consume, it says the change may or may not have been saved and to check `list_pantry_items` before trying again.
- Unexpected errors are reported to GlitchTip. For a failed query, the log and the report get the Postgres message, code and stack plus the SQL without its values. Postgres's `detail` field is left out because it can quote values. The request body, which Sentry attaches to reports by default, is dropped for `/mcp` because it holds the tool's input.
- Every call that reaches a tool logs one line with the tool name, household ID, duration and outcome. Item names, amounts and the user ID are left out, and so is `client_id`, which is the same for every app. Calls over the rate limit log one line per household per minute.
- Input that fails a tool's schema is rejected by the SDK before the wrapper runs, so it isn't logged.
- Requests and messages the SDK itself rejects are logged at `warn` through its `onerror` callbacks, with the parts that quote the request left out.

Sentry's ready-made MCP wrapper was rejected: it reports the raw error, and is mostly built for tracing, which Hyllan has turned off.

These tools were designed before stock status gained its fourth value, Empty (see [CONTEXT.md](../../CONTEXT.md)). `status` should follow the current four values.
