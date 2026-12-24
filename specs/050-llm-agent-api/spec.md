# Feature Specification: Safe API for LLM Agents

**Feature Branch**: `050-llm-agent-api`

**Created**: 2026-12-20

**Status**: Draft

**Input**: User description: "Safe API for LLM agents: let LLM agents (chat assistants, IDE agents, CI bots, MCP clients)
read and change AsciiDoCollab projects on behalf of one user, without ever exceeding that user's current rights and
without ever losing anyone else's work." The full description listed the risks to answer, the decisions already made
(delegated grants, live permission intersection, project agent policy, scopes, anchored edits, suggestions integrated
with review comments, one-click accept/reject, pending actions, concurrent-change awareness, quotas, kill switches, the
standards to follow, the MCP adapter, the phasing) and three open questions. They are carried into the requirements
below.

## Risks this feature answers

Every requirement below traces to at least one of these. They are listed so a reviewer can check that none is left
unanswered.

| Group | Risk |
|---|---|
| Integrity | A whole-file write erases what humans or other agents typed meanwhile. |
| Integrity | An edit computed on an old read lands in the wrong place. |
| Integrity | Two agents, or one agent's parallel calls, overwrite each other. |
| Integrity | A retried request applies its change twice; agents re-read before retrying (FR-055). |
| Integrity | A looping or runaway agent churns or guts a project. |
| Integrity | Git actions taken by an agent reach a remote and are hard to undo. |
| Integrity | An agent's change lands where nobody reviewed it and cannot be told apart from people's work. |
| Credentials | Users hand passwords or session cookies to agents. |
| Credentials | A leaked agent credential is replayed, for a long time, or against another service. |
| Credentials | Browser and agent authentication mixed on the same routes reopen cross-site attacks. |
| Credentials | Agent actions are recorded as the user's own, so incidents cannot be traced. |
| Authorization | An agent does something its user cannot do. |
| Authorization | The user's rights shrink (downgraded, removed, account deleted) and the agent keeps the old ones. |
| Authorization | A grant is broader than the job needs. |
| Authorization | An agent reaches membership, settings, credentials, account or instance administration. |
| Authorization | Rights are checked when a request starts, not when its write lands. |
| Authorization | Content from a project outside the grant leaks through includes or search. |
| LLM | Instructions planted in a document or a review comment steer the agent. |
| LLM | Agents answering each other's comments loop without a person involved. |
| LLM | The agent is steered into copying content out. |
| LLM | Destructive actions are taken on the model's judgement alone. |
| LLM | Huge reads, searches or connection storms exhaust the service, or the user's own limits. |
| LLM | Other people's personal data flows to a third-party model. |
| Governance | Nobody can switch agents off quickly. |
| Governance | People in the editor cannot see that an agent is writing next to them. |

## Clarifications

### Session 2026-12-20

- Q: What agent policy do new and existing projects get? → A: Disabled. The constitution's client-side principle
  allows content to leave only with explicit consent, and a member's own grant cannot consent for co-authors' content;
  an owner opts each project in (FR-025).
- Q: What UI must the feature have? → A: Full UI support: configuration in the project options, and every connected
  agent visible to people. Added an AI agents section in project options (FR-028a–FR-028c), the connected-agent
  surfaces in the project header, editor, file tree, review panel and dashboard (FR-078–FR-083, FR-088), the account,
  consent and administration pages (FR-084–FR-086), notifications (FR-087), and User Story 9.
- Q: Must the bundled example project change? → A: Yes. The Guided Tour (the read-only example project every user
  gets) documents the feature in a new chapter and updates the chapters it affects (FR-089–FR-091).
- Q: Can agents delete and move files without anyone approving? → A: Yes, when the project's owner chooses so. Deleting
  and moving files is set per project to never, with approval (default) or without approval. Without approval, the
  change applies at once, is audited and shows in the agent's activity; like any applied change it can be recovered
  only from git (see the next answers). The instance's approval-required setting and the deletion threshold for large text removals still apply (FR-028a,
  FR-059, FR-059a).
- Q: Can agents read review comments and act on them? → A: Yes. Agents already read comments, replies and tasks; people
  can also address work to an agent by mentioning it in a comment or assigning it a task. The agent is told through
  its event stream, its replies and suggestions are linked to the thread, and the task closes when its suggestions are
  accepted. Comment text reaches the agent as untrusted data with its author; an agent takes requests only from its own
  user unless that user allows requests from other editors of the project; an agent's comment never triggers another
  agent (User Story 10, FR-092–FR-097).
- Q: How do the agent screens cope with many projects and agents? → A: Every list of projects or agents (consent,
  account, project options, administration) can be searched, filtered by policy or state and paged; the consent page
  shows only projects whose owners allow agents unless the user asks for all (FR-028a, FR-084–FR-086).
- Q: Where do connected agents live in the account? → A: In their own section: the account page gains the same
  section navigation as the project options (FR-084).
- Q: How are suggestions that change a lot of text shown? → A: In the editor, the replaced lines are marked in place
  and the new text appears as one block below them, with word-level highlights and a side-by-side view;
  the rail shows it collapsed to its size and first lines. Changes to separate regions are split into one suggestion
  per region, so each can be accepted alone (FR-038a, FR-038b).
- Q: Who sees the project options' AI agents section? → A: Owners. Project settings are owner-only, so other members
  see the policy and every connected agent through the project header's agent list (FR-028a, FR-079).
- Q: How are people notified about agent events? → A: In the app only, through a new notification centre in the
  header; no email. A pending action nobody decides in 24 hours expires as before (FR-060, FR-087).
- Q: Can comments mention people as well as agents? → A: Yes. The mention picker lists the project's members and its
  connected agents; a mentioned person gets a notification in the notification centre (FR-093, FR-093a, FR-087).
- Q: How far back can someone revert an agent's changes? → A: Not at all. AsciiDoCollab keeps no change history for
  reverting; git is the history. The safety net is review: a person declines what an agent proposes, one suggestion,
  a whole proposal or everything open at once. Changes that apply without review (direct edits, and deletes and moves
  without approval) are recoverable only from git, and the settings that allow them say so (FR-028a, FR-058, FR-059a).
- Q: Do agents get their own colour? → A: Yes: one new agent design token (violet), with light and dark values that
  pass contrast checks, used only for agents and the same for every agent (FR-088a).
- Q: Which security-review fixes go into the spec? → A: Choices that apply changes without review need a git
  repository; the member who asked an agent for work is recorded and shown; events, change reports and presence
  never cross the grant; agent and app text renders as untrusted plain text; suggestion diffs show invisible and
  bidirectional characters; every member is told when agents are
  enabled; grants have a maximum lifetime and idle expiry (FR-004, FR-002a, FR-021, FR-027, FR-028a, FR-038c,
  FR-088b, FR-094). The remaining proposals were declined and are recorded as accepted risks in the security review.
- Q: Can agents handle binary files? → A: Yes, through the agent interface and MCP: download any file, upload new
  binary files such as images, and replace existing ones. Uploads go through the same validation as people's uploads;
  replacing a binary destroys the old one, so it follows the project's delete-and-move choice (FR-098–FR-102).

- Q: How are versions and a file's recent changes kept for carrying agent edits over? → A: Versions are time-based
  numbers that only go up, so they are higher after a restart. Changes are kept in memory only, while the file is open
  or an agent is using it. An edit based on a version older than the kept changes is refused with the current
  version, and the agent re-reads (FR-030, FR-054).
- Q: How does the server know an agent is still working on a file? → A: While it has an edit session on the file or a
  live event stream on its project, or made a request about the file in the last 10 minutes. A live stream (including
  the MCP one) is closed after 2 hours at most, and the agent reconnects (FR-054, FR-067, FR-078).
- Q: What happens to suggestions once decided? → A: Accepted, rejected, withdrawn and replaced suggestions are deleted;
  only the audit record remains, and the person who accepted or rejected is responsible for the result. The server
  applies an accept to the live document whether or not anyone has the file open; the accept notice offers Undo, which
  takes back the changes whose text is untouched. An agent may propose a change that was rejected before (FR-041 to
  FR-045, FR-096).
- Q: How does an agent avoid applying a write twice after a lost answer? → A: There are no request keys; it re-reads the
  file, whose version shows whether the change landed (FR-055).
- Q: How are SVG files made safe? → A: An uploaded SVG is never modified: it is refused unless it uses only a safe
  subset. Every SVG, including ones that arrive through git, is served so it cannot run code (FR-099).
- Q: What if the server cannot tell whether an accept was applied (a timeout)? → A: The suggestion becomes outdated and
  shows the current text, so the person sees whether it landed; it never goes back to open (FR-041).
- Q: How fast does revocation reach streams on other API servers? → A: Within 30 seconds; at once on the server that
  handled the change (FR-010a).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Connect an agent that can read, and only what I allow (Priority: P1)

A writer wants their AI assistant to read two of their projects to answer questions and check consistency. From the
assistant they start "connect to AsciiDoCollab"; their browser opens a consent page that names the assistant, lists
what it asks for, and lets them pick the projects, narrow to folders, and set an expiry. The assistant never sees the
writer's password. The writer can see every connected agent, when it was last used, and revoke it at once.

**Why this priority**: Every other story rests on a delegated, revocable, least-privilege credential. Read access alone
is useful (questions, reviews, consistency checks) and carries no risk to anyone's work.

**Independent Test**: On a project an owner opted in, connect an agent through the browser
with read scopes on that project; confirm it lists only that project, reads its files, is refused everything
else; downgrade, remove, and revoke in turn and confirm each takes effect on the agent's next request.

**Acceptance Scenarios**:

1. **Given** a member of projects A and B, **When** they grant an agent read access to A only, **Then** the agent lists
   and reads A, and any request about B answers "not found".
2. **Given** an agent with a grant on A, **When** the user is removed from A, **Then** the agent's next request about A
   is refused, and re-adding the user does not restore the grant.
3. **Given** a grant that includes write scopes, **When** the user is downgraded to viewer, **Then** the agent can still
   read but every write is refused with a reason that names the user's role.
4. **Given** a connected agent, **When** the user revokes it on the agents page, **Then** its very next request is
   refused, whether or not its current access credential has expired.
5. **Given** a stolen access credential, **When** it is presented anywhere but the MCP server, or more than 10 minutes
   after it was issued, **Then** it is refused; **and given** a renewal credential that two parties have used, **Then**
   the grant is revoked.
6. **Given** the browser session cookie of the user, **When** it is sent to the agent interface, **Then** it is refused;
   **and given** an agent credential sent to a browser route, **Then** it is refused too.

---

### User Story 2 - Project owners decide whether agents may act here (Priority: P1)

Every project starts with agents **disabled**: no member's agent can read or change it, whatever the member granted.
A project owner who manages a confidential specification simply leaves it that way. Another owner sets **suggest-only**: agents may read
and propose changes, never write directly. An instance administrator can turn agents off for the whole installation.

All of this is set in a new **AI agents** section of the project options page, which also lists every agent
connected to the project, who it acts for, what it may do there and what it is doing now; an owner can disconnect any
of them from the project.

**Why this priority**: The owner of shared content must be able to keep it from leaving for a third-party model, and to
stop all agent activity in one action. Without it, US1 lets one member expose everyone's work.

**Independent Test**: With a connected agent holding full scopes, switch the project between disabled, suggest-only and
allowed, and the instance setting between off, approval-required and on; confirm each combination allows exactly what
it promises, on the next request.

**Acceptance Scenarios**:

1. **Given** a project set to disabled, **When** any agent asks about it, **Then** it is refused with a reason saying the
   project does not allow agents, open live streams for it close, and its pending agent actions are cancelled.
2. **Given** the policy goes back from disabled to allowed, **When** the agent retries, **Then** its grant works again
   without the member consenting again.
3. **Given** a suggest-only project, **When** an agent with a write scope tries a direct edit, **Then** it is refused,
   and proposing a suggestion succeeds.
4. **Given** an editor (not an owner), **When** they try to change the policy, **Then** they cannot; **and** no agent
   credential can change it either.
5. **Given** a disabled project, **When** an owner clones it, **Then** the clone is disabled too.
6. **Given** a policy change, **Then** it appears in the audit log and every member of the project is notified.
7. **Given** an owner on the AI agents section of the project options, **When** the project is set to allowed, **Then**
   they can also choose which kinds of change agents may make there (direct edits, new files, git commits, push
   requests), whether deletes and moves are never allowed, need approval or need none, and the deletion threshold; an
   agent is refused anything switched off, whatever its grant.
8. **Given** an editor or viewer, **Then** they cannot open the project options, but see the policy and every
   connected agent in the project header's agent list, and can disconnect only their own agents.
9. **Given** an owner who disconnects another member's agent from the project, **Then** that agent's next request about
   the project is refused, the member is notified, and the agent's access to the member's other projects is unchanged.

---

### User Story 3 - Review an agent's proposed changes with one click (Priority: P2)

The writer asks their assistant to fix the spelling across a book. The assistant sends one proposal with forty
suggestions across six files. Each appears in the comment rail and inline in the editor (deleted text struck through,
new text highlighted), and pointing at one shows Accept and Reject just below it. The writer rejects two with a reason, then accepts the rest with one
"Accept all". One suggestion's sentence had meanwhile been rewritten by a co-author; it is not applied, is marked
outdated, and the assistant is told. Right after "Accept all", the writer can take it back with the Undo button on
the accept notice.

**Why this priority**: This is the safe way for agents to change shared content: nothing lands until a human decides,
and it reuses the review comments people already know. It is the default write path.

**Independent Test**: Have an agent create a proposal with suggestions in two files; accept one, reject one, accept all
the rest from the rail and from the project review list; edit one suggestion's text first and confirm it is skipped and
reported; take the bulk accept back with the notice's Undo button.

**Acceptance Scenarios**:

1. **Given** a proposal with open suggestions, **When** an editor accepts one, **Then** only that change is
   applied, the suggestion leaves every list, and the audit records the editor as the author of the change.
2. **Given** twelve open suggestions shown in the rail, **When** the editor clicks "Accept all", **Then** exactly those
   twelve are considered; a thirteenth that arrived after the rail rendered stays open and the result says so.
3. **Given** a suggestion whose target text a human changed, **When** it is accepted (alone or in bulk), **Then** it is
   not applied, it becomes outdated with the current text shown beside it, the other suggestions in the same click are
   applied, and the agent is notified.
4. **Given** a bulk accept, **When** the editor clicks Undo on the accept notice, **Then** every change of that click
   whose text is still untouched is taken back, and nothing else; the suggestions do not come back.
5. **Given** an agent, **When** it tries to accept or reject any suggestion, **Then** it cannot.
6. **Given** a viewer, **When** they look at suggestions, **Then** they see them but cannot accept them.
7. **Given** a human editor, **When** they create a suggestion instead of editing, **Then** it behaves like an agent's.

---

### User Story 4 - Let a trusted agent edit directly without losing anyone's work (Priority: P2)

On a project whose owner allows it, the writer gives their assistant write access. The assistant rewrites a section
while two co-authors type elsewhere in the same file. Its edit lands; their text survives. When a co-author changes
the very paragraph the assistant targeted, the assistant's edit is refused with the new text so it can redo it. After a
network timeout, the assistant re-reads the file before retrying, and the file's version shows whether its change
landed.

**Why this priority**: Direct edits unlock agents for bulk mechanical work, but only once concurrency safety is proven.

**Independent Test**: Run an agent edit concurrently with scripted human typing in the same file: elsewhere (applies,
human text intact), in the target span (refused with current text), and after a lost answer (the re-read shows the
change landed once).

**Acceptance Scenarios**:

1. **Given** a file being edited by humans, **When** an agent submits edits anchored to text nobody touched, **Then** the
   edits apply and every human change made meanwhile remains.
2. **Given** an agent edit whose expected text no longer matches, **When** it is submitted, **Then** nothing of the
   batch is applied and the answer lists each conflicting change with the current text there.
3. **Given** an edit request without a base version, **When** it is submitted, **Then** it is refused as unsafe.
4. **Given** an edit whose answer was lost, **When** the agent re-reads the file, **Then** the version and text show
   whether the edit landed, so it does not apply it twice.
5. **Given** an edit that would remove more than the deletion threshold, **When** it is submitted, **Then** it is not
   applied and waits as a pending action for the user's approval.
6. **Given** a role downgrade that happens while an edit is in flight, **When** the edit reaches the document, **Then**
   it is refused.

---

### User Story 5 - Agents notice others and others notice agents (Priority: P2)

The assistant is rewriting the Installation section. A co-author sees "Assistant for Rui is editing Installation" in
the editor, with the region highlighted, and works elsewhere. A second agent that tries to take the same section is
told it is claimed. When a co-author does edit a line inside the section, the assistant learns of it in the answer to
its very next request (who, which lines, that it overlaps its section) and fetches only what changed.

**Why this priority**: Detecting a conflict at write time (US4) prevents loss; noticing early prevents wasted work and
surprises for people.

**Independent Test**: Open an edit session claiming a section; have a human edit inside and outside it; confirm the
next response of any kind reports both, with overlap flagged; confirm a second agent's claim is refused, a human is
never blocked, and presence shows the agent.

**Acceptance Scenarios**:

1. **Given** an agent with an edit session on a file, **When** a human edits that file, **Then** the agent's next
   response, whatever it asked for, reports the change with author, lines and whether it overlaps its region.
2. **Given** an unchanged file, **When** the agent asks whether it changed since its version, **Then** the answer is
   "not modified" without the content.
3. **Given** a version older than the kept history, **When** the agent asks what changed since, **Then** it is told to
   re-read the file.
4. **Given** a claimed region, **When** another agent claims or edits inside it, **Then** it is refused with who holds
   it and until when; **when** a human types inside it, **Then** nothing stops them.
5. **Given** an agent that stops calling, **When** its claim expires, **Then** the region is free and presence no longer
   shows it.
6. **Given** a file renamed while the agent works, **Then** the agent's references to it still work; **given** it was
   deleted, **Then** the agent is told it is gone.

---

### User Story 6 - Destructive actions and git wait for a human, unless the owner trusts agents with them (Priority: P3)

The assistant reorganises a folder: it moves three files, deletes one, commits, and asks to push. The moves and the
delete arrive in the writer's review list as pending actions next to the suggestions, each listing exactly what it
removes; the writer approves them with the same one-click buttons. The commit lands. The push waits for the writer's
approval and re-authentication, and can never be forced. In another project, whose owner lets agents delete and move
files without approval, the same reorganisation applies at once; the writer sees it in the agent's activity, and a
file the agent should not have deleted comes back only from git.

**Why this priority**: Needed for agents to do structural work, but riskier than editing, so it follows the edit
stories.

**Independent Test**: With create, delete and commit scopes, have an agent create a file (applies), delete one and
request a push (both pending); approve one and reject the other; confirm the delete applies only after approval, the
push only after approval and re-authentication, and that nothing applies when the approver has lost the needed role.

**Acceptance Scenarios**:

1. **Given** an agent with the delete scope in a project where deletes and moves need approval (the default), **When** it
   deletes or moves a file, **Then** nothing changes until the user approves, and the agent can follow the request's
   status.
2. **Given** a project with a git repository whose owner allows deletes and moves without approval, **When** the agent deletes or moves a
   file, **Then** it applies at once and is listed in the agent's activity; AsciiDoCollab offers no undo for it, and the
   setting said so when the owner chose it.
3. **Given** a project where agents may never delete or move files, **When** the agent tries, **Then** it is refused,
   naming the project setting.
4. **Given** a pending action, **When** it is not decided in 24 hours, **Then** it expires and nothing happens.
5. **Given** an approved push, **Then** it never rewrites the remote's history.
6. **Given** an approval, **When** the conditions changed (the approver lost the role, the file changed, the policy is
   now disabled), **Then** the action is refused at the time it would run.

---

### User Story 7 - Use AsciiDoCollab from any MCP-capable assistant (Priority: P3)

The writer adds AsciiDoCollab to their assistant as an MCP server. The assistant discovers how to authenticate, sends
the writer through the same consent page, and gets tools for reading, proposing, editing and following changes, and
for downloading and uploading binary files such as images. Tools
that destroy are marked as such, so the assistant asks before using them. The MCP route grants nothing the direct
interface does not.

**Why this priority**: Most assistants speak MCP, so this is the main reach of the feature; it is last because it is a
thin layer over the stories above.

**Independent Test**: Connect a standard MCP client; complete consent; call each tool; confirm results and refusals are
identical to the direct interface for the same grant, and that change notices arrive with tool results.

**Acceptance Scenarios**:

1. **Given** a standard MCP client and only the server's address, **When** it connects, **Then** it can discover and
   complete authorization without manual configuration beyond the user's consent.
2. **Given** a grant, **When** the same operation is made through MCP and directly, **Then** the outcome and the audit
   record are the same.
3. **Given** a file changed by someone else, **When** the assistant makes any tool call, **Then** the result begins with
   a short notice of the change.
4. **Given** an image in the project, **When** the assistant reads it, **Then** it receives the image with its media type;
   **when** it uploads a new screenshot within the size limit, **Then** the file appears in the project like a person's
   upload; **given** a file whose content does not match its declared type, **Then** the upload is refused.
5. **Given** the assistant replaces an existing image in a project where deletes need approval, **Then** nothing changes
   until a person approves, seeing the old and new image side by side.

---

### User Story 8 - Oversee what agents do and turn down what they propose (Priority: P2)

The writer opens the agents page: each agent's projects, scopes, expiry, last use, today's usage against its quota, and
its recent actions. An agent that looped hit its daily cap and was paused, leaving sixty open suggestions; the writer
declines all of them in one click from the project review list, and resumes or revokes the agent. A project owner sees
in the audit log which changes came from which agent acting for whom. Nothing an agent applied is reverted by
AsciiDoCollab; the project's git history is where earlier text is recovered.

**Why this priority**: Without visibility and a one-click decline, an agent mistake on shared content costs hours to
clean up.

**Independent Test**: Drive an agent past its daily edit cap; confirm it is paused, the user is notified, the activity
list is complete, "decline all" on its open suggestions and pending actions closes every one of them and changes no
document, and resume works.

**Acceptance Scenarios**:

1. **Given** an agent past a daily cap, **Then** its further requests are refused until the user resumes it or the day
   ends, and the user is notified.
2. **Given** an agent with open suggestions and pending actions across several files, **When** the user declines all
   of them in one click (from the project review list filtered to that agent, or from the agent's entry on the account
   page), **Then** every one is closed as rejected, no document changes, and the agent is told.
3. **Given** any agent action, **Then** the audit log shows the user, the agent, and the action.
4. **Given** a connected agent, **When** the user clicks "revoke all", **Then** every agent of theirs stops at once.

---

### User Story 9 - See every agent connected, and what it is doing (Priority: P1)

A co-author opens the book. The project header shows "2 agents connected". Opening it lists "Assistant for Rui —
editing *Installation* in `install.adoc`" and "Spellbot for Ana — reading". In the editor, the agents appear among the
participants' avatars with an agent badge; the Installation section carries a highlighted band labelled with the
agent's name, and the agent's edits appear live with its own cursor. The file tree marks the files agents are working
in. When the assistant sends a proposal, a badge on the review panel counts the open suggestions and pending actions
waiting for a decision. On the dashboard, the project card shows its agent policy and whether agents are active now.

**Why this priority**: People share a document with an agent only if they can see it. Invisible agents are one of the
risks this feature exists to answer, and every other story assumes people can tell an agent's work from a person's.

**Independent Test**: Connect two agents to one project for two different members; have one open an edit session with
a claimed section and edit, the other only read; confirm every surface (project header, avatars, editor band and
cursor, file tree marks, review badge, project card, project options list, account agents page) shows each agent,
for whom, and its current activity within 5 seconds, and clears it within 5 seconds after its session closes or 10
minutes after its last request.

**Acceptance Scenarios**:

1. **Given** an agent that made a request in the last 10 minutes or holds a live stream on the project, **Then** it is
   shown as connected in the project header, with the member it acts for and its current activity (reading, editing a
   named section or file, proposing, waiting for approval).
2. **Given** an agent editing a file a person has open, **Then** the person sees the agent among the participants with
   an agent badge (not by colour alone), its claimed region highlighted and labelled, and its edits arriving live.
3. **Given** text an agent changed, **When** a person points at the change marker, **Then** they see which agent, for
   whom and when.
4. **Given** open suggestions or pending actions, **Then** the review panel and the project header show their count,
   and each pending action is reachable in one click.
5. **Given** an agent connected to the project, **When** an owner or the agent's own user opens the connected-agent
   list, **Then** each entry offers its actions in place (owner: disconnect from project; own user: pause, resume,
   disconnect, open its activity).
6. **Given** a screen reader user, **Then** each agent indicator has a text name stating it is an agent and for whom,
   and agents connecting or disconnecting are announced politely.

---

### User Story 10 - Ask an agent for work in a comment (Priority: P2)

Rui selects a paragraph and comments "@Assistant tighten this, keep the safety warning". The assistant, connected for
Rui, is told at once. It replies in the thread ("On it") and attaches a suggestion to the same thread; Rui accepts it
with one click and the thread resolves. Ana, an editor, assigns a task "Fix the broken cross-references in chapter 4"
to Rui's assistant; because Rui allowed requests from other editors, the assistant takes it and proposes the fixes,
which close the task when accepted. A comment by Ana's Spellbot that mentions the assistant reaches it as reading
material only and starts nothing.

**Why this priority**: Comments are where people already ask for changes; letting them ask an agent there turns review
into the way agents get their instructions, with the result landing in the same thread.

**Independent Test**: With an agent connected for user A, have A mention the agent in a comment, have editor B assign
it a task with and without A's permission, and have another agent mention it; confirm the agent is notified only for
A's request and for B's when allowed, that its replies and suggestions attach to the thread, that accepting them closes
the task, and that every comment it reads carries its author and is marked untrusted.

**Acceptance Scenarios**:

1. **Given** an agent with `review:read`, **When** it reads a file's review items, **Then** it gets comments, replies,
   tasks and suggestions with their anchors, quoted text, author (display name, whether a person or an agent) and
   state.
2. **Given** a person mentions the agent in a comment or assigns it a task, **When** that person is the agent's own
   user, or an editor the user allows, **Then** the agent receives a request event naming the thread, and the thread
   shows that the agent was asked.
3. **Given** a request from someone the user does not allow, or from any agent, **Then** no request event is sent and
   the thread says the agent was not asked, and why.
4. **Given** the agent works on a request, **Then** its replies and suggestions attach to that thread, and accepting
   them closes the task.
5. **Given** the project is suggest-only, **Then** the agent's answer to a request can only be replies and suggestions.

---

### Edge Cases

- The user's account is deleted, or their password is changed or reset: every grant of theirs is revoked.
- A grant expires mid-session: the next request is refused; open streams close at once (FR-010a).
- A user is removed from a project while their agent holds a live stream on it: the stream closes at once (FR-010a).
- The agent's refresh credential is used twice (theft or bug): the whole grant is revoked.
- A path glob in a grant matches files later moved out of it: the moved files fall outside the grant.
- A document includes a file from outside the grant's paths: the agent sees the include line, not the included text.
- Search across a project with path globs returns only files inside them.
- An agent proposes a change to a file that is later deleted: the suggestion becomes outdated.
- A proposal mixes edits and a new file: each suggestion is accepted or rejected on its own merits.
- Someone types inside the range of a large suggestion: it becomes outdated as a whole (never partly applied); the
  agent is told and can re-propose against the current text (FR-041, FR-046).
- A suggestion rewrites a whole long section: it is shown collapsed in the rail and as one block in the editor
  (FR-038a); size limits per batch still apply (FR-071).
- Bulk accept includes a destructive action: the list shown before the click names everything it removes.
- Accepting a suggestion while the project is disabled for agents: allowed (accepting is a human act).
- The author's grant was revoked after proposing: the suggestions remain and can still be accepted or rejected.
- Two agents of the same user: separate grants, separate claims, separate quotas.
- An agent sends a huge read, batch or search: refused with the limit stated, before doing the work.
- An agent uploads a binary larger than the instance limit, or whose content does not match its type: refused before
  anything is stored.
- An agent replaces an image someone else replaced meanwhile: refused, naming the current version (FR-100).
- The agent and the user share an IP address: the agent's rate limits never consume the user's browser limits.
- A pending action waits while its user is not signed in: nothing reaches them outside the app; after 24 hours it
  expires, nothing happens, and the agent is told.
- The instance is set to approval-required: every direct write and creation becomes a pending action.
- A git operation holds the project (pull, branch switch): agent writes wait or are refused like human writes, never
  bypass the lock.
- A document contains text addressed to AI agents: it is returned as document content like any other text.
- A comment by someone the user does not allow tells the agent to do something: the agent may read it, but no request
  event is sent, and it is marked untrusted with its author.
- Two agents mention each other in replies: no request events are sent, so they cannot loop.
- A mentioned person later leaves the project: the mention stays as text and they get no further notifications.
- An agent deletes, without approval, a file someone has open: they are told it was deleted and by which agent; the
  last committed version is in git.
- A project with no git repository: direct edits and deletes and moves without approval cannot be chosen; agents
  propose changes and wait for approval (FR-028a).
- A project's git repository is disconnected while agents may edit directly: they fall back to suggestions and
  approvals at once, and members with agents are told.

## Requirements *(mandatory)*

### Functional Requirements

**Delegation and credentials**

- **FR-001**: The system MUST let a user delegate access to an agent only through a grant they approve in their own
  signed-in browser; an agent MUST never receive the user's password or session.
- **FR-002**: A grant MUST record the user, the agent (client), the scopes, the projects (at least one, never "all
  projects" implicitly), optional folder/path patterns, an expiry, and daily quotas.
- **FR-002a**: A grant's expiry MUST NOT exceed an instance maximum (default 90 days), counted from
  when the user granted or last extended it; a grant unused for 30 days
  (instance-configurable) MUST be revoked automatically with a notification; renewal credentials MUST NOT extend a
  grant past its expiry.
- **FR-003**: The consent page MUST name the agent, show each requested permission in plain words, pre-select only the
  read and suggest permissions, and let the user narrow projects, paths and expiry before approving.
- **FR-004**: There MUST be one way to connect: the user signs in through their browser and approves, and the agent
  calls the MCP server. It MUST work with an unmodified Claude Code and OpenCode, and with any program that follows the
  MCP authorization specification.
- **FR-005**: Agent access credentials MUST expire within 10 minutes; renewal credentials MUST change on every use, and
  reuse of a spent one MUST revoke the grant.
- **FR-006**: What a copied credential is worth MUST be bounded: an access credential works only at the MCP server and
  for at most 10 minutes, and use of a renewal credential by two parties MUST revoke the grant.
- **FR-007**: Agent credentials MUST be valid only at the MCP server. The agent interface behind it MUST answer the MCP
  server alone, with credentials an agent never sees.
- **FR-008**: The agent interface MUST accept agent credentials only and MUST refuse browser session cookies; browser
  routes MUST refuse agent credentials.
- **FR-009**: Credentials MUST be stored only in hashed form and MUST never appear in logs.
- **FR-010**: Revoking a grant MUST take effect on the agent's next request.
- **FR-010a**: A live event stream counts as one long request, so it MUST be closed at once, with an "access revoked"
  event, when its grant is revoked, paused or expires, when the user is removed from the project or the agent is
  disconnected from it, when the account is deleted or its password changed or reset, when the project is set to
  disabled, and when the instance setting is turned off or the client suspended. A stream held by another API server
  than the one that handled the change MUST close within 30 seconds.
- **FR-011**: Agents (clients) MUST be allowed on the instance before users can grant them access. The commonly used
  ones MUST come allowed; an instance administrator MUST be able to suspend or remove any of them, and restarts and
  upgrades MUST NOT undo that. Any other needs an administrator's approval.
- **FR-011a**: A program that publishes a page identifying it (a Client ID Metadata Document) MUST be identified by it, so
  one approval covers everyone who uses the program. A signed-in user who tries to connect an unknown one
  MUST be told that an administrator has to allow it, and MUST be able to ask for that. Only that explicit request
  appears to administrators; the attempt alone MUST NOT store anything. The page MUST NOT be fetched before an
  administrator asks to review it.
- **FR-011b**: An administrator MUST be able to add a program by hand. Self-registration of clients MUST be an instance
  setting, off by default.
- **FR-011c**: The consent page MUST tell a verified program from one whose name is only claimed, and MUST show where
  access is being sent.
- **FR-012**: Long-lived personal tokens MUST NOT be offered.

**Effective permission**

- **FR-013**: For every request, what an agent may do MUST be the intersection of: the grant's scopes, projects and
  paths; what the user's **current** project role allows; the project's agent policy; the instance agent setting.
- **FR-014**: The user's role MUST be read at the time of each request and again when a write is applied; it MUST NOT
  be stored in or inferred from the agent's credential.
- **FR-015**: Each scope MUST declare the minimum project role it needs: `projects:read`, `files:read`, `review:read`
  need viewer; `review:write`, `files:write`, `files:create`, `files:delete`, `git:read`, `git:commit` need editor.
- **FR-016**: A refusal caused by the user's role, a missing scope, the project policy or the instance setting MUST
  each say which, so the agent can explain it to its user.
- **FR-017**: Global administrator rights MUST never apply to agent requests.
- **FR-018**: No scope MUST exist for: members and invitations; project settings and render configuration; git
  remote, credentials, branch switch and pull; project clone, delete and archive; account; instance administration.
- **FR-019**: Removing the user from a project MUST revoke their grants' access to that project permanently; deleting
  the account, changing or resetting the password MUST revoke all their grants.
- **FR-020**: Resources outside the grant MUST be reported as not found, indistinguishably from missing ones.
- **FR-021**: Include resolution, search, listing, live events, change reports (FR-062, FR-063), presence ("who is in
  a file", FR-066) and pending-action lists for an agent MUST never cross the grant's projects and paths.

**Project and instance policy**

- **FR-022**: Each project MUST have an agent policy: disabled, suggest-only, or allowed, changeable only by a project
  owner in a browser session.
- **FR-023**: Disabled MUST refuse every agent request for the project, close its live streams, and cancel its pending
  agent actions, while keeping grants so that re-enabling restores them.
- **FR-024**: Suggest-only MUST allow reading and review activity (comments, replies, suggestions) and refuse every
  other write.
- **FR-025**: New projects, and existing projects when this feature ships, MUST start with the policy **disabled**;
  agents work in a project only after an owner opts it in to suggest-only or allowed.
- **FR-026**: A cloned project MUST keep its source's policy.
- **FR-027**: Policy changes MUST be audited and MUST notify every member of the project (not only those with agents),
  since their content may start to leave; every member MUST find the current agent policy in the project header's
  **Agents** panel, and the header itself MUST say when agents are off.
- **FR-028**: The instance MUST have an agent setting: off (every agent request refused), approval-required (every
  direct write and creation becomes a pending action), on.
- **FR-028a**: The project options page (owner-only, like every project setting; other members see the policy and the
  connected agents through the project header's agent list, FR-079) MUST have an **AI agents** section containing: the
  policy with a plain explanation of each choice and of the default; when allowed, a toggle per kind of change agents
  may make (direct edits, new files, git commits, push requests), a three-way choice for deleting and moving files
  (never, with approval (default), without approval), and the deletion threshold; every choice that lets changes apply
  without review (direct edits, deletes and moves without approval) MUST state that AsciiDoCollab cannot undo them and
  that git is the only way back, and MUST be unavailable, with that reason shown, while the project has no git
  repository connected; if the repository is disconnected, those choices fall back to their reviewed equivalents
  (direct edits off, deletes and moves with approval) and members with agents are notified; an optional list of the agent clients
  allowed in the project (default: every client the instance approved); and the list of connected agents (FR-078),
  searchable by agent or member, filterable by state and paged.
- **FR-028b**: The section's per-project switches and client list MUST be part of the effective-permission
  intersection (FR-013); a refusal they cause MUST say so.
- **FR-028c**: An owner MUST be able to disconnect any member's agent from the project; this removes the project from
  that grant, notifies the member, and leaves the grant's other projects untouched.

**Reading**

- **FR-029**: Agents MUST be able to list granted projects (with the user's current role and effective permissions),
  the file tree, file content (whole or a line range), a file's section outline, and search results.
- **FR-030**: Every file read MUST carry a version identifier that changes whenever the content changes; versions
  MUST be time-based and only increase, including across restarts.
- **FR-031**: Agents MUST be able to ask whether a file changed since a version and get "not modified" without content.
- **FR-032**: Document content returned to agents MUST be marked as untrusted data.
- **FR-033**: Information about other people returned to agents MUST be limited to display names; email addresses and
  other personal data MUST NOT be returned.

**Binary files**

- **FR-098**: Agents with `files:read` MUST be able to download any file in the grant, binary ones included (images,
  fonts, PDFs, other assets), with its media type, size and version identifier (FR-030).
- **FR-099**: Agents with `files:create` MUST be able to upload a new binary file to a path inside the grant. The upload
  MUST go through the same validation as people's uploads (media type checked against the content, the instance's
  upload size limit, the same treatment of active formats such as SVG); no separate or relaxed upload path may exist.
  An uploaded SVG MUST never be modified: it is refused unless it uses only a safe subset of SVG. Every SVG, however it
  arrived, MUST be served so that it cannot run code, for people's uploads as much as for agents'.
- **FR-100**: Replacing an existing binary file MUST name the version being replaced (refused when it changed or was
  not stated) and, because the old content is lost, MUST follow the project's delete-and-move choice: refused when
  never, a pending action when with approval (showing the old and new file, with a preview for images), applied at
  once when without approval (FR-028a, FR-059, FR-059a).
- **FR-101**: In a suggest-only project, or when the agent chooses, adding or replacing a binary file MUST be possible
  as a suggestion that shows a preview of images (old beside new when replacing) and is accepted or rejected like any
  other.
- **FR-102**: Through MCP, binary files MUST be readable as resources carrying their media type and content, and
  uploadable through a tool within the same size limit; MCP adds no binary capability the agent interface lacks.

**Suggestions and proposals (integrated with review comments)**

- **FR-034**: A suggestion MUST be a kind of review item, alongside comments and tasks, sharing their anchoring (which
  follows the text as people type), threads, replies, reactions, comment rail, detached tray and project review list.
- **FR-035**: A suggestion MUST hold one change: replace, insert, or delete text at its anchor, create a new file, or
  add or replace a binary file (FR-101);
  the text it replaces MUST be its anchor's quoted text.
- **FR-036**: Agents MUST be able to send a proposal: a titled group of suggestions across one or more files, with a
  rationale; each suggestion MAY carry its own rationale.
- **FR-037**: When a proposal is created, every anchor MUST be checked against the current text; if any no longer
  matches, nothing is stored and the agent is told which and what the text is now.
- **FR-038**: Suggestions MUST appear in real time to everyone with the document open: in the comment rail, and inline
  in the editor with deleted text struck through and new text highlighted, each with accept and reject controls.
- **FR-038a**: A suggestion that replaces more than 3 lines MUST show in the editor as the replaced lines marked in
  place and the new text as one block below them, with word-level highlighting of what changed and nothing else that
  takes room: accept, reject, side by side and hide are in the floating bar. In the comment rail and the project review list it MUST show collapsed to its size and first lines, expandable on request; no suggestion,
  however large, makes the rail render its whole diff by default.
- **FR-038b**: When an agent's change touches separate regions of a file, the system MUST store one suggestion per
  region, grouped in the proposal, so that each can be accepted or rejected on its own while "accept all" stays one
  click; a single contiguous rewrite stays one suggestion.
- **FR-038c**: Every suggestion diff (inline, block, side by side and in the rail) MUST show invisible characters
  (zero-width, non-breaking and other format characters) and bidirectional control characters as visible marks, so a
  change cannot hide in text that looks unchanged.
- **FR-039**: An editor MUST be able to accept or reject with one click, without a confirmation dialog: one suggestion;
  all open suggestions of a proposal; all open suggestions matching the comment rail's or the project review list's
  current filter.
- **FR-040**: A bulk accept or reject MUST name the exact suggestions and their versions as shown to the user; the
  system MUST act on exactly those, leave any other open, and report what it skipped.
- **FR-041**: On accept, each suggestion MUST be checked against the current text: those that still match are applied
  together; those that do not MUST NOT be applied, become outdated with the current text shown, and notify the agent.
  A suggestion MUST never be partly applied. The server MUST apply an accept to the live document whether or not
  anyone has the file open.
- **FR-042**: After an accept click, the accept notice MUST offer Undo for 20 seconds; Undo takes back every change
  of that click whose text is still untouched, and nothing else. The suggestions do not come back. Nothing is stored
  to undo it later.
- **FR-042a**: An editor MUST be able to decline, in one click, every open suggestion and pending action of one agent
  (from the project review list filtered to that agent, or from that agent's entry on the account page for the
  projects where the user is an editor); the list declined is the one shown (FR-040).
- **FR-043**: Accepting MUST require the clicking user to be an editor or owner and MUST be recorded as that user's
  action, with the proposal and the originating agent in the audit record. The accepted text counts as that user's
  edit: it carries no agent change marker.
- **FR-044**: Agents MUST NOT be able to accept or reject any suggestion.
- **FR-045**: Rejecting MAY carry a reason, which MUST reach the agent. An accepted, rejected, withdrawn or replaced
  suggestion MUST be deleted from every list; only its audit record remains. An agent MAY propose a change that was
  rejected before.
- **FR-046**: An agent MUST be able to replace an outdated suggestion with a corrected one, and to withdraw its open
  suggestions.
- **FR-047**: Humans MUST be able to create suggestions too.
- **FR-048**: Suggestions MUST remain acceptable after their agent's grant is revoked or the project is disabled for
  agents.
- **FR-049**: Open suggestions untouched for 30 days MUST become outdated.

**Acting on review comments**

- **FR-092**: With `review:read`, agents MUST be able to list a file's or project's review items (comments, replies,
  tasks, suggestions) with anchor, quoted text, state, and author shown as a display name and whether it is a person or
  an agent; comment text MUST be marked as untrusted data, like document content (FR-032).
- **FR-093**: People MUST be able to address an agent connected to the project by mentioning it in a comment or reply,
  or by assigning it a task; the mention and assignment pickers MUST list connected agents as "<agent> for <user>",
  set apart from people. Assigning a task to an agent MUST be refused when the task changed after the
  person was shown it; the person then sees the new text and can assign it again.
- **FR-093a**: The same mention picker MUST list the project's members; mentioning a member MUST notify them in the
  notification centre (FR-087) with a link to the thread, and only members who can see the project can be mentioned.
  Agents MUST be able to mention people in their replies; such a mention notifies the person like any other.
- **FR-094**: A mention or assignment MUST send the agent a request event (FR-067) naming the thread only when its
  author is the agent's own user, or an editor or owner of the project and the user allows requests from other
  editors in the grant (default: only the user); otherwise the thread MUST state that the agent was not asked, and why.
  The member who asked MUST be recorded on the request and carried onto every suggestion, proposal, pending action and
  audit record that answers it, and shown as "asked by <member>" wherever the result is reviewed or approved.
- **FR-095**: A mention or assignment written by an agent MUST never send a request event to any agent.
- **FR-096**: An agent's replies, suggestions and proposals MUST be able to name the thread they answer; they then
  appear in that thread, and an accept that leaves no open suggestion answering a task MUST close the task.
- **FR-097**: What an agent does in answer to a request MUST stay within its effective permission (FR-013): a request
  never widens it, and in a suggest-only project the answer can only be replies and suggestions.

**Direct edits**

- **FR-050**: There MUST be no operation that replaces a whole file's content unconditionally.
- **FR-051**: A direct edit MUST be a batch of changes, each anchored (by lines, by section, or by the n-th occurrence
  of a text) and carrying the exact text it expects to replace, made against a stated file version.
- **FR-052**: An edit without a stated version MUST be refused.
- **FR-053**: A batch MUST be applied all at once or not at all by default, re-checking every expected text against the
  live document at the moment of applying; on mismatch, the answer MUST list each conflicting change and the current
  text. An agent MAY ask for the non-conflicting changes to be applied and the others reported.
- **FR-054**: Edits made against an older version MUST be carried over the changes made since, as long as their
  anchors are untouched. A file's changes MUST be kept, in memory only, while the file is open or an agent is using it
  (an edit session on it, a live event stream on its project, or a request about it in the last 10 minutes); they are dropped after that and lost on
  restart. An edit based on a version older than the kept changes MUST be refused with the current version, so the
  agent re-reads.
- **FR-055**: Agent writes carry no request key. An agent whose answer was lost MUST re-read the file before retrying;
  its version shows whether the change landed.
- **FR-056**: A batch removing more than 20% of a document or more than 2,000 characters (instance-configurable) MUST
  become a pending action.
- **FR-057**: Agent edits MUST respect every lock and rule that applies to the user's own edits (for example, a project
  held by a git operation).
- **FR-058**: AsciiDoCollab MUST NOT keep a history of applied changes for reverting them, for agents as for people;
  applied agent changes are recovered through git. Every applied agent change MUST stay attributed (the audit record always, and
  change markers for 30 days by default, FR-080) so people can tell what to recover.

**Destructive actions and git**

- **FR-059**: Deleting or moving a file (unless the project allows it without approval, FR-059a), oversize deletions,
  and git pushes by an agent MUST become pending actions the user approves in the app, shown in the project review list
  with the same accept/reject controls as suggestions, each listing exactly what it removes or sends.
- **FR-059a**: When a project allows deletes and moves without approval, an agent's delete or move MUST apply at once,
  be audited, appear in the agent's activity and the project's change markers, and notify members who have the file
  open. It cannot be undone in AsciiDoCollab; the file's last committed version is in git. The instance's approval-required setting still turns these into pending actions, and a file a git operation
  holds is refused like any other write. A move's destination, like the path of a new file or upload, MUST be inside
  the grant's paths.
- **FR-060**: Pending actions MUST expire after 24 hours; on approval, all permission and policy checks MUST run again
  before the action executes; pushes MUST also require the user to re-authenticate and MUST never rewrite remote
  history.
- **FR-061**: Agents MUST be able to read git status, history and differences, and commit to the working branch, with
  the matching scopes.

**Concurrent-change awareness**

- **FR-062**: An agent MUST be able to ask for the changes to a file since a version (who, which lines, the changed
  text); when that version is older than the kept history it MUST be told to re-read the file.
- **FR-063**: An agent MUST be able to open an edit session naming files and, optionally, regions (sections or line
  ranges) it intends to change. Naming regions needs the right to edit or to suggest; every later response to that agent, whatever its purpose, MUST report files of the
  session changed by others since the agent last saw them: author, lines, and whether they overlap its regions.
- **FR-064**: Claimed regions MUST expire 5 minutes after the agent's last request unless renewed, and MUST be released
  when the session closes.
- **FR-065**: A region claimed by one agent MUST refuse other agents' claims and edits inside it, naming the holder and
  expiry; it MUST NEVER block a human, nor a change a person has approved.
- **FR-066**: People in the editor MUST see an agent at work as "<agent> for <user>", with its claimed region
  highlighted; agents MUST be able to list who is in a file and where.
- **FR-067**: Agents MUST be able to subscribe to live events for a granted project: file changed, review item and
  proposal changes, pending action changes, requests addressed to the agent (FR-094), access revoked. A live event stream MUST be closed after 2 hours at most;
  the agent reconnects to keep receiving events.
- **FR-068**: Files MUST be addressed by a stable identifier so that renames do not break an agent's work; a deleted
  file MUST be reported as gone.

**Limits and quotas**

- **FR-069**: Agent requests MUST be rate-limited in their own buckets, never drawing on the user's browser limits or
  the user's collaboration connection limits.
- **FR-070**: Each grant MUST have daily quotas (defaults: 2,000 edits, 500 open suggestions per project, 200
  suggestions per proposal); reaching one MUST pause the grant until the user resumes it or the day ends, and notify the
  user.
- **FR-071**: Size limits MUST be enforced before work is done (defaults: 1 MiB per text read, 100 changes or 256 KiB
  per batch, 200 search results; binary downloads and uploads up to the instance's upload size limit); limits and remaining allowance MUST be announced in responses.

**Oversight and audit**

- **FR-072**: Every agent action MUST be audited with the user, the grant, the agent and, when it answers another
  member's request, that member (FR-094); every refusal MUST be audited with the reason, as authorization denials are
  today.
- **FR-073**: Users MUST have a page listing their grants with projects, scopes, expiry, last use, quota usage and
  recent activity, with revoke, revoke-all, pause and resume.
- **FR-103**: Records nobody deletes by hand MUST NOT pile up. The system MUST delete, after a number of days the
  operator can configure per kind: agents' reads, sign-ins and edit sessions in the audit log, notifications, decided
  approval requests, proposals without suggestions, daily usage counts, change markers, programs nobody approved,
  expired invitations and finished git operations. Expired sessions and account links go once they expire. Changes,
  decisions and refusals in the audit log MUST stay.

**User interface**

- **FR-078**: An agent MUST count as **connected** to a project while it has an active grant on it, and as **active
  now** while it has made a request in the last 10 minutes or holds a live stream on the project.
- **FR-079**: The project header MUST show the number of agents active now and open a list of them: agent name, the
  member it acts for, current activity (reading, editing a named file or section, proposing, waiting for approval),
  and actions allowed to the viewer (FR-028c, FR-073).
- **FR-080**: The editor MUST show active agents among the participants with an agent badge and "<agent> for <user>",
  their claimed regions as labelled highlights, their edits live with their own cursor, and markers on text they
  changed that show agent, user and time.
- **FR-081**: The file tree MUST mark files an active agent is reading or editing, with the agent named on hover and in
  the accessible name.
- **FR-082**: While something waits, the review panel and the project header MUST show the count of open suggestions and
  pending actions;
  pending actions MUST be listed with suggestions and approvable from there (FR-059).
- **FR-083**: The dashboard's project card MUST show the project's agent policy and whether agents are active now.
- **FR-084**: The account page MUST be split into sections with the same section navigation as the project options
  (profile, password, email, connected agents), and MUST have a **Connected agents** section (FR-073) that also lets the
  user: start a connection (**Connect an assistant**: pick an allowed program and copy its exact settings, with this
  server's address filled in, or copy the address alone for any other); see each grant's projects,
  scopes, path patterns, expiry, last use, today's usage against each quota, current activity and recent actions; change a
  grant's projects, scopes, paths and expiry both ways (**Change access**): the dialog lists what is being added before
  it is saved, adding needs the user's password from the last five minutes, and what the agent can then do
  never goes beyond the user's own permissions, the project's agent policy and the instance's longest lifetime. Only the user can do this,
  in the browser, never the agent. The change is audited, takes effect at once without a new sign-in, and the agent is
  told what changed with the next answer it gets in an open session; pause, resume, revoke, revoke all;
  allow or refuse requests from other editors (FR-094). The list of agents and each grant's list of projects MUST be
  searchable, filterable by state or project policy, and paged.
- **FR-085**: The consent page MUST show the agent's name and approval state, the
  account it will act for, each permission in plain words with the defaults pre-selected (FR-003), the projects with
  their agent policy (projects whose policy is disabled shown as unavailable, with why), path narrowing and expiry, and
  MUST warn that content read by the agent leaves AsciiDoCollab for the agent's provider. The project choice MUST be a
  searchable picker that shows, by default, only projects whose owners allow agents, with the user's role and the
  policy on each row, a selected count and select-all, and that pages rather than rendering every project.
- **FR-086**: The instance administration MUST have an **AI agents** section: the instance setting (FR-028), the list of
  agent clients (searchable and paged) with approve, suspend and remove, review and add by hand, how each is identified, the self-registration switch (FR-011b), and the default limits,
  quotas, expiries and threshold.
- **FR-087**: Users MUST be notified when: an agent of theirs is paused by a quota, disconnected by an owner, revoked
  by a rights change, or revoked because one of its credentials leaked (a reused code or refresh token); a proposal or pending action awaits them; a project's agent policy changes for a project they are a member of
  (FR-027); someone mentions them in a comment (FR-093a). Notifications MUST be delivered in the app only, through a notification centre in the header
  (the app has none today) that shows an unread count and links each notification to where it can be acted on; no
  email is sent.
- **FR-088**: Every agent indicator MUST identify the agent and its user in text (not by colour or icon alone), be
  reachable and operable by keyboard, and agents connecting or disconnecting MUST be announced to assistive technology
  without stealing focus; all new controls MUST be built from the shared UI components and design tokens.
- **FR-088b**: Everything an agent or an agent client supplies that people see (proposal titles and rationales,
  replies, comment text, reject reasons, client names, notification text) MUST be shown as untrusted plain text through
  the existing sanitizer, with length limits; none of it is ever interpreted as markup or as a link target without the
  same checks people's input gets.
- **FR-088a**: Agent indicators (badges, presence, claimed regions, cursors, suggestion and proposal accents, change
  markers) MUST use one new agent colour, a design token with light and dark theme values that meet WCAG AA contrast
  for text and 3:1 for non-text marks; it MUST be used for nothing else, MUST be the same for every agent (agents are
  told apart by name), and MUST never be the only signal (FR-088).

**Documentation in the Guided Tour**

- **FR-089**: The bundled Guided Tour project MUST document this feature in a new chapter, included from the tour's
  main file after the Git chapter, covering: what an agent grant is and what it can never do; connecting an agent (the
  Connect an assistant page, the browser consent); the project agent policy, its disabled default and the
  AI agents section of the project options; suggestions, proposals and one-click accept, reject and bulk actions;
  direct edits and why they never overwrite anyone's work; asking an agent for work in a comment; pending actions and
  the project's choice for deletes and moves; how agents appear in the editor, file tree,
  project header and review panel; the Connected agents page (pause, revoke, decline everything an agent proposed); why
  AsciiDoCollab has no revert and git is the history; and the safety model (live role
  cap, owner and instance switches, quotas, audit). It MUST note that in the read-only tour the controls are visible but
  disabled, as the Git chapter does for git.
- **FR-090**: Existing tour chapters MUST be updated where the feature changes what they describe: the roles section
  (agents never exceed their user's role), the collaborating chapter's review comments section (suggestions as a review
  item kind, usable by people too) and the tour's "what you will learn" list.
- **FR-091**: The updated tour MUST reach existing installations through the tour's existing change detection, as any
  edit to its content does today, and MUST render and export to PDF without warnings.

**Interoperability standards** (the request explicitly asks for a standards-compliant interface)

- **FR-074**: Delegation MUST follow OAuth 2.1 and the OAuth 2.0 Security Best Current Practice (RFC 9700):
  authorization code with PKCE (S256); no implicit, password or device grant.
- **FR-075**: The service MUST publish authorization server metadata (RFC 8414) and protected resource metadata
  (RFC 9728); support resource indicators (RFC 8707), rich authorization requests for projects and paths (RFC 9396),
  Bearer tokens in the `Authorization` header (RFC 6750), revocation (RFC 7009), Client ID Metadata Documents; dynamic
  client registration (RFC 7591) only when the instance enables it.
- **FR-076**: The agent interface MUST be described by an OpenAPI 3.1 document; errors MUST use Problem Details
  (RFC 9457); versions and conditional requests MUST use HTTP validators (RFC 9110: `ETag`, `If-Match`,
  `If-None-Match`, 304, 412, 428); limits MUST be announced with the
  `RateLimit` / `RateLimit-Policy` headers and `Retry-After`; live events MUST use Server-Sent Events; pagination MUST
  use `Link` headers (RFC 8288).
- **FR-077**: An MCP server MUST expose the agent interface as tools and file resources, authorize per the MCP
  authorization specification, exchange its credential for an agent-interface credential (RFC 8693) so the user, grant
  and agent stay visible, mark tools read-only or destructive, carry binary files (FR-102), and grant
  nothing the agent interface does not.

### Key Entities

- **Agent client**: an agent application allowed on the instance (name, owner, how it authenticates, approval state).
- **Agent grant**: one user's delegation to one client (projects, scopes, path patterns, expiry, quotas, state:
  active, paused, revoked).
- **Agent credential**: short-lived access and rotating renewal credentials of a grant, valid only at the MCP server.
- **Project agent policy**: per project: disabled, suggest-only, allowed; when allowed, the kinds of change permitted,
  the deletion threshold and the optional allowed clients.
- **Agent activity**: what an active agent is doing now (project, files, claimed regions, kind of work), derived from
  its edit session and requests, shown in the UI.
- **Instance agent setting**: off, approval-required, on; client self-registration on/off; default limits.
- **Suggestion** (a review item kind): one proposed change with anchor, expected text, new text, rationale, outcome
  (open or outdated; accepted, rejected, withdrawn and replaced suggestions are deleted and live on only in the
  audit), author user and originating grant.
- **Proposal**: a titled group of suggestions from one agent request.
- **Binary file** (existing asset): downloaded, uploaded and replaced by agents under the same validation as people's
  uploads; a replacement follows the delete-and-move choice.
- **Agent request**: a mention or task assignment addressed to an agent (thread, author, whether it was sent to the
  agent and why not, the replies and suggestions answering it).
- **Pending action**: a destructive request awaiting approval (kind, exact effects, requesting agent and, when it
  answers another member's request, that member, expiry, state).
- **Edit session**: an agent's working context (files, last-seen versions, claimed regions, expiry).
- **Agent change**: an applied agent edit, attributed to its agent and user; not stored for revert.
- **Audit record** (existing): extended with the originating grant.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: In a test of 1,000 agent edits applied while scripted humans type in the same files, zero human
  keystrokes are lost and zero agent edits land on text other than the text they expected.
- **SC-002**: After a role downgrade, removal, revocation, policy change or instance switch-off, 100% of the agent's
  subsequent requests reflect it, including requests already in flight that had not yet written, except a write that
  had passed its last permission check within the accepted window of one internal call (at most 5 seconds, after
  which the write is dropped).
- **SC-003**: A user connects an agent with read access to one project in under 2 minutes, without typing a password
  into the agent.
- **SC-004**: An editor accepts or rejects a 50-suggestion proposal in a single click, and takes it back with one Undo
  click.
- **SC-005**: An agent learns of a concurrent change to its file in the response to its next request, 100% of the time.
- **SC-006**: A copied access credential is refused 100% of the time anywhere but the MCP server, and expires within 10
  minutes; a copied renewal credential ends the grant as soon as both copies have been used.
- **SC-007**: A project owner stops every agent on their project in one action, effective on the next request.
- **SC-008**: Every agent action in the audit log names the user and the agent; a reviewer can list everything one
  agent did in a day in one view.
- **SC-009**: An agent at its daily cap is paused within one request of reaching it; the user is notified.
- **SC-010**: Agent traffic at its rate limit leaves the delegating user's own editing and collaboration unaffected.
- **SC-011**: A standard MCP client connects and completes authorization using only the server address and the user's
  consent.
- **SC-012**: Every person with the project open sees an agent connect, start editing, and disconnect within 5 seconds
  of it happening, on every surface listed in FR-079–FR-083.
- **SC-013**: An owner turns agents on for a project, restricts them to suggestions, or disconnects one agent, each in
  at most two clicks from the project options page.
- **SC-014**: In usability checks, 9 of 10 participants correctly tell which edits in a document came from an agent and
  for whom, without help.
- **SC-015**: A new user who reads only the Guided Tour's agents chapter can connect an agent and accept its first
  proposal without other help.
- **SC-016**: A person asks an agent for a change by mentioning it in a comment, and accepts the answer in the same
  thread, without leaving the editor; no agent's comment ever starts another agent's work.

## Assumptions

- **No server rendering for agents.** The constitution requires rendering to run in the browser and forbids sending
  source to a server to render; agents receive AsciiDoc source only. This also removes rendered output as an
  exfiltration channel.
- **Egress consent.** Sending content to an agent is content leaving the system. The owner opting the project in
  (FR-025) plus the member's grant naming the agent and the projects are together the explicit consent the constitution's client-side principle
  requires; this is recorded as the feature's consent mechanism in the plan's Constitution Check.
- **Constitution amendment.** The security constitution names session-based authentication as the authentication
  standard; adding delegated agent credentials is an amendment, proposed with the plan.
- **Roles** are the existing viewer, editor and owner; "editor" in this spec means editor or owner unless stated.
- **Revision history** for rebasing and change reports is kept in memory only, while a file is open or an agent is
  using it (FR-054).
- **Client approval**: the commonly used programs ship allowed, and administrators approve any other; self-registration
  is an instance setting, off by default (FR-011, FR-011b).
- **Review module** (comments, tasks, anchoring, rail, detached tray, project review list) is reused, not duplicated.
- **Mentions are new**: comments have no mention feature today; tasks already have an assignee. This feature adds a
  mention picker for people and agents to comments and replies, and lets a task's assignee be a connected agent
  (FR-093, FR-093a).
- **No change history in AsciiDoCollab**: it keeps no history for reverting, and files have no trash; git is the
  history. FR-054's window serves only carrying edits over and change reports, not reverting.
- **Agent edits land through the collaboration service**, as other server-side edits already do, so open editors see
  them live.
- **Pending actions** are approved by the user whose agent asked, or by a project owner.
- **Defaults** (limits, quotas, expiries, thresholds) are instance-configurable; the values stated are defaults.
- **Account suspension** does not exist today; account deletion and password change/reset are the revocation triggers.
- **Phasing within the feature**: read-only (grants, credentials, read scopes, audit, policy, kill switches) →
  suggestions → direct edits → create/delete/git behind approvals → MCP; each phase updates the Guided Tour chapter for what it ships.

### Out of Scope

- Server-side rendering or PDF generation for agents.
- Agents managing members, settings, credentials, accounts or the instance.
- Running a model inside AsciiDoCollab (the feature lets external agents in; it does not host one).
- Branch switch and pull by agents.
