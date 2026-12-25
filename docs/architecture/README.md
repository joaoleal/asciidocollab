# Architecture model

A [LikeC4](https://likec4.dev) model of this repository: what runs and where state lives, the thirteen workspaces and how they may depend on each other, the ports and their adapters, the paths an edit, a pull, a PDF and an agent's edit take, the production stack, and CI.

## Viewing it

```bash
make -C docs/architecture architecture         # one self-contained HTML page
make -C docs/architecture architecture-serve   # dev server, reloads as you edit
make -C docs/architecture architecture-site    # static site, for hosting
make -C docs/architecture architecture-clean   # remove the output
make -C docs/architecture                      # list the targets
```

Output lands in `build/` beside these sources and is ignored by git. The single-file page opens straight from the filesystem: no server, no network.

The renderer runs through `npx` at a version pinned in the `Makefile`, so nothing is installed into the workspace and the page does not change under you. The `likec4-dsl` skill, which `scripts/ai/sync.sh` installs into `.agents/skills`, is from the same version.

## Files

| File                 | What it holds                                                                                 |
|----------------------|-----------------------------------------------------------------------------------------------|
| `spec.c4`            | The vocabulary: colours, element kinds, tags, relationship kinds                              |
| `model.c4`           | People, apps, stores, outside services, and what they say to each other                       |
| `packages.c4`        | The libraries, the domain's use cases and ports, the adapters, and every workspace dependency |
| `deployment.c4`      | The production compose stack                                                                  |
| `ci.c4`              | The CI and website workflows, with a view each                                                |
| `views.c4`           | The other views                                                                               |
| `likec4.config.json` | The project's title, right-angled edges everywhere, and solid as the default line             |
| `.likec4/`           | Saved layouts: pinned positions and connectors, one file per view                             |
| `Makefile`           | Rendering the above                                                                           |

## The views

In the order LikeC4 lists them, from overview to detail. The numbers are part of the titles; *Order of the views* below says why.

**1 Overview**

- **`index`**: C4 level 1, context. Who uses AsciiDoCollab, people and AI agents, and what it touches from outside.
- **`layers`**: the source. The thirteen workspaces in stacked bands, outermost at the top, and every dependency between them.
- **`containers`** and **`state`**: C4 level 2. Which process calls which, then which process uses which store.

**2 Apps**, C4 level 3

- **`browser`** and **`browserServers`**: the parts of the browser application, then what each asks of the servers.
- **`api`**, **`apiUseCases`** and **`apiGit`**: who calls the API and how a change is announced, the use cases each route runs, and the git routes.
- **`collab`**: the collaboration server.
- **`gitWorker`**, **`gitWorkerRemote`** and **`gitWorkerPorts`**: how work comes in, how git and a git host are reached, and the ports implemented there.
- **`mcp`**: the MCP server, which agents talk to.

**3 Packages**, C4 level 3

- **`domainAccounts`**, **`domainProjects`**, **`domainFiles`** and **`domainGit`**: the use cases and the ports they reach through.
- **`portsDatabase`** and **`portsServices`**: the infrastructure adapter behind each port.
- **`infrastructure`**: what those adapters reach.
- **`asciidocPdf`**: the PDF engine.

**4 Agents**, each small enough to lay out automatically

- **`agentContainers`**: how an agent, the MCP app and a member's browser reach the API.
- **`agentUseCases`**: which route runs which use case.
- **`agentPortsUsed`**, **`agentReviewPorts`**, **`agentSweeps`** and **`agentPortsOther`**: what the agent, review, sweep and other use cases reach.
- **`agentPortsImplemented`** and **`agentAdaptersReach`**: the adapters behind the API-side ports, and what they reach.
- **`agentLiveState`** and **`agentLiveAdapters`**: the live-side ports collab runs, and their adapters.
- **`collabAgents`**: the parts of collab agents added.

**5 Flows**, step by step as sequences: **`coEdit`**, **`renameFile`**, **`pull`**, **`remotePush`**, **`htmlPreview`**, **`exportPdf`**, **`agentSignInFlow`**, **`agentEditFlow`** and **`acceptSuggestionFlow`**.

**6 Deployment**: **`production`**, the same processes as containers on one Docker host.

**7 CI**: **`ci`**, which job waits for which, and which can block a merge, and **`website`**, how the website is built and published.

Each layer has one colour, the same in every view: apps blue, adapters green, contracts indigo, the domain red, the core brown, test tooling purple. Ports and use cases take the domain's colour, and an adapter takes the colour of the workspace it is in and has its own shape. Supporting modules are dark grey, stores teal, and things outside the repository light grey. The question mark in the corner of a view opens its key.

## Order of the views

Every title is `'<folder> / <number> <name>'`, as in `'2 Apps / 2.05 The API: git routes'`. LikeC4 sorts by text, so the numbers are what makes the order:

- The landing page sorts all views by title and ignores folders, so the number starts with the folder's own.
- It compares character by character, which puts `2.10` before `2.9`. Write two digits: `2.09`, `2.10`.
- The view menu sorts folders by name, and views within a folder by their order in the source, so keep the source in the order of the numbers.

To add a view, put it in the folder it belongs to, after the more general ones, and renumber those behind it. Do not start a folder for one view that fits another. Refer to a view by its id, never by its title or number: ids do not change, and the links to a view are made of them. The zoom link of an element goes to the first view `of` it in the source, so check it, and set `navigateTo`, when you move or add one. A `/` in a title starts a folder; write `\/` for a plain one.

## Rules for the diagrams

Follow these in every view, whenever you change one.

- Draw connectors at right angles.
- Keep connectors from crossing.
- Keep the workspace graph in one diagram, `layers`. It has more edges than can be drawn without a crossing, so give each source workspace its own line colour, keep the crossings as few as you can, and let lines cross only at a right angle and in different colours.
- Connectors to the same element may merge next to that element. Connectors from the same element may merge next to it.
- Connectors with both different sources and different targets never overlap.
- Never run a connector through a card, and never put a label on another connector.
- Draw layers as stacked bands in their real order, outermost at the top, with dependencies pointing inward.
- If any other view cannot meet these rules, rearrange it first, then split it. Never drop a true relationship silently: the description says what a view leaves out.
- Draw what is optional, or not covered by the architecture guard, with a dashed border, and say so in words.
- Keep a card's text short enough not to be cut off. The card shows `summary`; the detail goes in `description`.
- Bundle every logo. The page loads nothing from the network.
- Pin LikeC4 to an exact version.

In a sequence, a message may cross the lifeline of a participant it does not concern. That is how the notation works.

Nothing checks these rules for you. After an edit:

1. Run `architecture-validate`. It fails if a saved layout no longer matches the model, and knows nothing about crossings.
2. If it reports a layout drift, update that layout as described below.
3. Build, and look at every view in light and in dark. An edit can move things in a view you did not touch.

## Saved layouts

Automatic layout cannot always avoid a crossing, so most views have their positions and connectors saved in `.likec4/<view>.likec4.snap`. Titles, descriptions and colours still come from the sources. `index`, `gitWorkerPorts`, `mcp`, `website`, the agent views and the sequences are laid out automatically.

When an element or a relationship in a saved view changes:

1. Run `architecture-serve` and open the view. A warning sign appears in the toolbar.
2. Click it, then click **Sync with latest**. The saved connectors stay as they were. A new one is added with a simple route of its own, which may well break the rules.
3. Click **Edit** and drag things until the rules hold. Every move is saved at once, and reroutes the connectors of what you moved.
4. In `layers`, both steps shrink the bands to fit their cards. In the file, give the four `@gr` elements back the `x` and `width` that `git diff` shows they had.

**Reset manual** deletes the file and returns to automatic layout, which brings crossings back.

## Reading the workspace graph

The colour of a line says which workspace it leaves; the view's description lists them. The style says what kind of dependency it is:

- **Solid (`depends`)**: declared in `dependencies`. There are twenty-nine.
- **Dashed, "tests only" (`devdepends`)**: declared only in `devDependencies`. There are six.

`onion.config.json` sets what each layer may import, and `scripts/ci/architecture-guard.mjs` fails the build on anything else. Two things it does not tell you:

- It covers eleven of the thirteen workspaces, and fails when an app is missing. `db` and `testing` are not layers in that file, and have a dashed border here.
- `api`, `collab`, `git-worker` and `infrastructure` declare `@asciidocollab/db`, but only `testing` imports it. The others import `@prisma/client`, which that package generates.

`shared` and `domain` share a band because neither may depend on the other. `shared` has to work in a browser, so it mirrors a value the domain owns instead of importing it, and a test holds the two equal.

## Logos

The icons in `ci` and `website` come with LikeC4, from its `@likec4/icons` package (MIT), and are drawn into the page. The Docker and Ruby logos are from its `tech` set, the rest, with the GitHub and Git marks, are [Bootstrap Icons](https://icons.getbootstrap.com/) (MIT). The logos remain trademarks of their owners, used here only to name the tools.

## Keeping it true

Nothing checks this model against the code. When the two disagree, the code is right.

It needs updating when a workspace gains or drops a dependency, when a port, adapter or group of use cases is added, when two processes start talking or stop, when the order of steps in a sequence changes, or when the compose file or a CI job does. Which checks are required to merge is set in the branch protection of `main` on GitHub, not in the tree.

## Not modelled

- **The role check, the audit log and the logger**: nearly every use case has them, so the domain views say so in words instead.
- **Development and end to end stacks**: only the production compose file is drawn.
- **The database schema**: `packages/db/prisma/schema.prisma` is readable as it is.
- **Single sign-on**: there is none yet.
- **The steps inside a CI job**: `ci` stops at what a job checks.
