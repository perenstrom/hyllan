# Issue tracker: Linear

Issues and specs (PRDs) for this repo are tracked in Linear, in the **hyllan** project (`/per-enstrom/project/hyllan-5b8a73c0069f/`).

## Conventions

- **Create an issue**: use the connected Linear MCP tools (e.g. `mcp__linear__create_issue` or equivalent) to create the issue in the `hyllan` project. Include a clear title and a full description/body.
- **Read an issue**: fetch it via the Linear MCP tools by issue ID or URL. Closed tickets get archived to stay under the free plan's issue cap; a `PER-` ID that Linear doesn't have is in `docs/ticket-ledger.md`, with pointers to any ADR or CONTEXT.md entry it produced.
- **List issues**: query the Linear MCP tools, scoped to the `hyllan` project, filtering by label/state as needed.
- **Comment on an issue**: use the Linear MCP tools' comment-creation call.
- **Apply / remove labels**: use the Linear MCP tools' label-update call.
- **Close / change state**: use the Linear MCP tools' state-update call (Linear uses workflow states rather than a simple open/closed flag — pick the state that matches "closed" for this workflow, e.g. Done/Canceled).

If no Linear MCP server is connected in the current session, don't guess at an API call — tell the user what issue/comment/label change you'd make and ask them to apply it in Linear themselves.

## Branch names and auto-close

Linear's GitHub integration auto-completes a ticket when a PR referencing it merges — via that ticket's Linear-suggested branch name or an ID in the commit/PR text — regardless of whether the PR actually implements the fix. A docs-only or exploratory PR that reuses an implementation ticket's branch name will silently mark it Done before the real work lands.

- Only use a ticket's Linear-suggested branch name (and the bare `(PER-XXX)` commit suffix, see README.md's Commits section) for the PR that actually finishes that ticket.
- For work that merely relates to a ticket without finishing it — docs, ADR amendments, research, triage notes — use a plain branch name that doesn't contain the ticket ID, and reference the ticket in the commit body as `Refs PER-XXX` instead.
- If you discover a ticket was auto-closed by a non-implementing PR (check its Linear attachments — a "Done" ticket whose only linked PR is docs-only is the tell), flag it to the user rather than silently reopening it.

## When a skill says "publish to the issue tracker"

Create a new issue in the `hyllan` Linear project via the Linear MCP tools.

## When a skill says "fetch the relevant ticket"

Fetch the issue from Linear via the Linear MCP tools, using the ID or URL the user provided.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a Linear issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body.
- **Child ticket**: a Linear sub-issue of the map, labelled `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, assign it to the driving dev.
- **Blocking**: Linear's native issue relations (`blocks` / `blocked by`). A ticket is unblocked when every blocker is in a closed state.
- **Frontier query**: list the map's open sub-issues, drop any with an open blocking relation or an assignee; first in map order wins.
- **Claim**: assign the issue to yourself — the session's first write.
- **Resolve**: comment with the answer, move the issue to a closed state, then append a context pointer (gist + link) to the map's Decisions-so-far.
