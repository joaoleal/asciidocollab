# Quickstart: validating the agent API end to end

**Feature**: `050-llm-agent-api` | Contracts: [oauth](./contracts/oauth.md), [agent API](./contracts/agent-api.md),
[MCP](./contracts/mcp.md), [internal collab](./contracts/internal-collab.md), [browser](./contracts/browser-api.md).

## Prerequisites

- Dev stack up: `scripts/dev.sh` (API on `:4000`, collab, web on `:3000`, Postgres, and the MCP server at
  `http://localhost:4005/mcp`). Proofs and resources name the public URL `http://localhost:3000`, which in
  development routes neither `/mcp`, `/oauth` nor `/.well-known`: point the agent at `:4000` and the MCP client at
  `:4005` while it signs for `:3000`. Behind the production edge everything is one origin.
- Two accounts, Rui (owner of project *Book*) and Ana (editor of *Book*); a second project *Secret* owned by Rui.
- *Book* connected to a git repository (a local bare remote is enough).
- An admin account to switch the instance setting.
- A test agent: the `agent:demo` tool in `apps/api` (a `*.tool.ts` script) that holds an ES256 key, runs the code or
  device flow, signs DPoP proofs and calls the agent API; or any MCP client for the MCP steps.

## Scenarios

| # | Steps | Expected |
|---|---|---|
| 1 | Admin: instance `on`; approve the demo client. Rui: *Book* → Project settings → AI agents → **Suggest only**. | Every member of *Book* gets a notification; header shows the policy. |
| 2 | `agent:demo connect --device`; Rui enters the code at `/device`, selects *Book*, read + suggest. | Tokens issued; `GET /agent/v1/projects` lists *Book* only; *Secret* answers 404. |
| 3 | Copy the access token into `curl` without a DPoP proof; then send the browser cookie to `/agent/v1/projects`. | Both refused (401). |
| 4 | Agent reads `chapters/install.adoc`, keeps the `ETag`; Ana types in the file; agent `GET …/changes?since=`. | Report names Ana and the lines; `If-None-Match` with the new version → 304. |
| 5 | Agent sends a proposal with suggestions in two separate regions of one file and one in another file. | Three suggestions appear live in Rui's rail and editor; large one collapsed; invisible characters marked. |
| 6 | Ana edits one suggested sentence; Rui clicks **Accept all**; then **Undo** on the accept notice. Close every editor and accept another suggestion from the project review list. | Two applied and removed from the rail, one outdated with the current text, agent notified, audit names Rui; Undo restores the text of both, the suggestions do not come back; the last accept applies with no editor open. |
| 7 | Rui sets **Allowed** + direct edits. Agent opens an edit session on *Installation* and edits it while Ana types elsewhere; a second agent tries to claim it. | Edit applies, Ana's text intact, agent band visible to Ana within 5 s; second claim → 409 naming the holder. |
| 8 | Agent resends step 7's edit after dropping the answer, re-reading first. | The re-read version and text show the edit landed; a blind resend of the same replacement is refused as a conflict. |
| 9 | Agent submits an edit removing 30 % of a file. | 202 pending action; Rui sees it in the review queue. |
| 10 | Ana connects her own agent with write scopes; Rui downgrades Ana to viewer; her agent edits. | 403 `refusal.reason=role`. |
| 11 | Agent deletes a file (deletes with approval); Rui approves. Switch to **without approval**; delete again. Disconnect git. | First waits then applies; second applies at once and shows in activity; after disconnect the choice falls back to with approval and members with agents are notified. |
| 12 | Agent uploads a PNG; then a file named `.png` holding HTML; then an SVG with a `<script>` and a `javascript:` link; then replaces the PNG with `If-Match`; then moves a file from `drafts/` to outside the grant's paths. | First 201; second 415; the SVG is refused (415, naming the script and the link) and nothing is stored; an SVG pulled from git is served unchanged with CSP `sandbox`; replace becomes a pending action showing old and new images; the move is refused with 404. |
| 13 | Ana mentions Rui's agent: once without, once with "allow requests from editors". Another agent mentions it too. | Request event only in the allowed case; thread says why not otherwise; agent's reply and suggestion attach to the thread with "asked by Ana". |
| 14 | Agent opens the event stream; Rui sets *Book* to **Disabled**. | `access-revoked` event, stream closes, pending actions cancelled, suggestions still acceptable. |
| 15 | Drive the agent past its daily edit quota. | Paused within one request; Rui notified; **Decline all** for the agent closes every open item, no document changes. |
| 16 | Connect an MCP client with only the server address. | Discovery, consent, tools listed with hints; `read_file` result equals the agent API's; audit identical. |
| 17 | Open the Guided Tour. | New AI agents chapter after Git; renders and exports to PDF without warnings. |

## Test suites to run

Per AGENTS.md, for every package touched: `cd packages/domain && npx jest`, `cd packages/infrastructure && npx jest`,
`pnpm --filter @asciidocollab/api test`, `pnpm --filter @asciidocollab/collab test`,
`pnpm --filter @asciidocollab/web test`, the new `apps/mcp` suite, and the e2e suite through the `quality-gate` skill.
The concurrency property (SC-001) is a collab integration test: 1,000 anchored edits against scripted Yjs clients,
asserting no lost keystroke and no edit applied to unexpected text.
