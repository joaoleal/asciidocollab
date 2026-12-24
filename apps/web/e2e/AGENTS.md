# E2E specs (`apps/web/e2e`)

How to run the suite (isolated stack, the machine-wide lock, local gotchas) is in the `quality-gate`
skill (`.claude/skills/quality-gate/SKILL.md`).

**No spec skips.** Every stack starts what the specs need, the git worker, a local git remote and the MCP server
included (`helpers/git.ts` finds the remote, `helpers/mcp.ts` the MCP server). Something a run cannot be given (the wasm engine, poppler) is asked for with
`requirePrerequisite` (`helpers/prerequisites.ts`), which fails the test. A tool that checks nothing (measuring,
capturing, emptying a stack) is a `*.tool.ts`, run by its `tool:*` script.

**One account, three workers — editor preferences are shared state.** Every spec signs in as the same
test administrator (`ensureTestUser`), so the preferences the API stores on that account
(`scrollSyncEnabled`, `softWrap`, `previewStyle`, `spellcheckEnabled`) are visible to every other spec: a fresh browser
context does not isolate them, because the panel reads them back from the server at mount. Three
things keep that honest, and the third is the one that actually removes the race:

1. a test that DEPENDS on a value seeds it (`setEditorPreferences`, `apps/web/e2e/helpers/editor-preferences.ts`)
   instead of trusting the default;
2. a test that CHANGES one puts it back (`resetEditorPreferences` in an `afterEach`, after the project cleanup so a
   failed restore cannot strand a project);
3. every such spec file is routed into the serialized `chromium-prefs` project (`PREFERENCE_SPECS` in
   `playwright.config.ts`), so no two of them are ever in flight at once.

(1) and (2) alone are not enough: seconds pass between a seed and the page mounting that reads it, and
another worker clicking a style or a toggle inside that window still decides what the first spec sees.
A new spec that touches any of these preferences belongs in `PREFERENCE_SPECS`. Skipping (2) is how a
"disabled by default" assertion in one file starts failing — permanently, retries included — because
another file clicked a toggle.

**Open registration is one setting for the whole stack.** A spec that opens or closes it, or needs it closed, belongs in
`REGISTRATION_SPECS` in `playwright.config.ts`, which runs one at a time.

**`toolbarRows` is never written to the shared account, not even with a restore.** The editor ribbon's layout
(one or two lines of tools) changes every toolbar's height, so a leaked value would move every other spec's
measurements. A spec that needs a layout answers the preferences itself: `page.route` the GET to the stored values with
`toolbarRows` overridden, and the PUT with what was sent (`stubPreferences` in `editor-ribbon.spec.ts`). That spec
therefore stays out of `PREFERENCE_SPECS`.

**The instance agent setting is shared state too.** A spec that changes `/admin/agents/settings` (turning agents on,
off, or back to what it found) belongs in `AGENT_SETTING_SPECS` (`playwright.config.ts`), whose project runs its
members one at a time: one spec turning agents off refuses the agent another spec is driving. Client
self-registration is part of the same setting.

**The client list is shared state as well.** A spec removes the programs it added. It never removes a preconfigured
one, because removal is final: suspend it and reinstate it.

**An assistant knows the public URL, and its requests go to the server behind it.** No edge joins them in an e2e stack:
advertised addresses name the web origin, while `/oauth` and `/.well-known` are served by the API and `/mcp` by the MCP
server. `edgeAddress` and `edgeFetch` (`helpers/mcp.ts`) map one to the other for the real MCP SDK client.

**Every test agent signs in the real way** (`signIn`, `helpers/agent.ts`): consent page, PKCE, a listener on a free port
of this machine. Specs about the agent interface's behaviour use `connectAgent` and `agentRequest`, which then stand in
for the MCP server: they exchange the token at `/internal/agent/exchange` and call `/agent/v1` with the service secret.
They read it from `ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET`, which must be the value the API was started with.
