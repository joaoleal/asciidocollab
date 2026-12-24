---
document_type: security-review
review_type: plan
assessment_date: 2026-12-20
codebase_analyzed: asciidocollab — specs/050-llm-agent-api
total_files_analyzed: 5
total_findings: 14
overall_risk: HIGH
critical_count: 0
high_count: 1
medium_count: 6
low_count: 4
informational_count: 3
owasp_categories: [A01, A02, A05, A06, A07]
cwe_ids: [CWE-799, CWE-441, CWE-863, CWE-79, CWE-451, CWE-1007, CWE-307, CWE-770, CWE-639, CWE-359, CWE-613, CWE-346, CWE-1021, CWE-1039]
asvs_version: unknown
asvs_requirements: []
mitre_techniques: [T1485, T1528, T1550.001, T1566]
coverage_complete: false
coverage_caveats:
  - "No plan.md exists yet; the specification was reviewed in its place, so technology, data-flow and deployment decisions are not yet reviewable."
  - "No security-constraints.md for the feature; none to reconcile."
  - "flash-mem is not installed and no security memory exists for this feature; no historical findings to revalidate."
  - "ASVS identifiers are not mapped: no verified, version-qualified mapping was made."
  - "Architecture Guard artifact review was not run in this pass (available as /speckit-architecture-guard-ag-review-artifacts)."
field_summaries:
  document_type: "Always 'security-review'. Allows indexers to skip non-review documents."
  review_type: "Which command generated this document: audit, branch, staged, plan, tasks, followup, export, or verify."
  coverage_complete: "Whether every planned surface was reviewed and closed; false when any caveat applies."
  coverage_caveats: "Why the review is incomplete (required when coverage_complete is false)."
  assessment_date: "ISO 8601 date the review was performed (YYYY-MM-DD)."
  overall_risk: "Highest severity tier with active findings (CRITICAL, HIGH, MEDIUM, LOW, INFORMATIONAL), or NONE when no active findings exist."
  critical_count: "Number of Critical findings (CVSS 9.0-10.0)."
  high_count: "Number of High findings (CVSS 7.0-8.9)."
  medium_count: "Number of Medium findings (CVSS 4.0-6.9)."
  low_count: "Number of Low findings (CVSS 0.1-3.9)."
  informational_count: "Number of Informational findings."
  owasp_categories: "OWASP Top 10 2025 categories (A01-A10) that have at least one finding."
  cwe_ids: "CWE identifiers referenced in this document."
  asvs_requirements: "Verified, version-qualified ASVS requirements mapped to findings."
  mitre_techniques: "MITRE ATT&CK techniques applicable to findings."
  finding_id: "Unique finding identifier (SEC-NNN) for cross-referencing and task linkage."
  location: "Artifact or code path and line number supporting the finding (path/to/artifact:line)."
  owasp_category: "OWASP Top 10 2025 category for this finding (AXX:2025-Name)."
  cwe: "Common Weakness Enumeration identifier with short name (CWE-NNN: Name)."
  cvss_score: "Versioned CVSS score; a CVSS 4.0 score is computed from cvss_vector when one is given, and kept as supplied without one. Preserve explicitly versioned historical CVSS 3.1 values."
  cvss_vector: "CVSS vector for the finding; for 4.0 the CLI computes the score from it (JSON key cvssVector)."
  security_task: "Security task ID for backlog tracking and remediation follow-up (TASK-SEC-NNN). Supports legacy spec_kit_task as alias."
---

# Security review — Safe API for LLM agents (specification stage)

## Executive summary

The specification is security-forward: the live permission intersection, the disabled-by-default project policy,
sender-constrained short-lived credentials, cookie/agent route separation, "not found" for out-of-grant resources,
agents never accepting their own suggestions, and anchored edits with no whole-file write remove the largest risks
before any code exists.

One **High** gap remains. Since the latest clarification removed every revert path ("git is the history"), the only
guard against an agent gutting a project is the deletion threshold, and that threshold is **per batch**. Many small
batches, or file deletes allowed without approval, bypass it within the daily quota, and in a project without a git
repository the loss is permanent.

Six **Medium** gaps are specification omissions rather than wrong decisions: a confused-deputy path through mentions
by other editors; live streams, change reports and presence not explicitly re-authorized or path-filtered; agent-
supplied strings rendered in other people's UI; hidden payloads in bulk-accepted suggestions; device-code phishing and
brute force; and OAuth endpoint rate limits not tied to the constitution's configurable-limit rule.

Score bands below are qualitative estimates (no CVSS vectors computed at specification stage).

## Artifacts reviewed

| Artifact | Path |
|---|---|
| Specification | `specs/050-llm-agent-api/spec.md` (commit 97c83c8a) |
| Spec quality checklist | `specs/050-llm-agent-api/checklists/requirements.md` |
| Security constitution | `.specify/memory/security_constitution.md` (v1.3.0) |
| Governance constitution | `.specify/memory/constitution.md` — Principles IX (untrusted input) and X (no egress without consent) |
| Edge security headers | `docker/Caddyfile:54-88` (CSP, frame-ancestors) — read to verify SEC-012 |

Not available: `plan.md`, `security-constraints.md`, security memory. Configuration: no `security-review.yml`; defaults
used (no exclusions, no focus, no minimum severity).

## Findings

### Design gaps

#### SEC-001 — Deletion threshold is per batch, so cumulative destruction bypasses it, with no way back (High)

- **Location**: `specs/050-llm-agent-api/spec.md:612` (FR-056), `:622` (FR-059a), `:657` (FR-070); clarification "no revert" (`:89`)
- **OWASP**: A06:2025-Insecure Design · **CWE**: CWE-799: Improper Control of Interaction Frequency · **MITRE**: T1485 Data Destruction
- **Severity rationale (High)**: a prompt-injected, looping or compromised agent with a direct-edit grant on an
  "allowed" project can remove a document in steps under 20% / 2,000 characters each, within the 2,000-edit daily
  quota; with "deletes and moves without approval", whole files go with no threshold at all. FR-058 now forbids any
  revert history, so recovery depends on git, which a project may not have (edge case at `:450`). Integrity and
  availability impact is high; exploitation needs only a misbehaving agent, which the risk table itself anticipates.
- **Gap**: no cumulative limit per file or project; no per-day cap on file deletes/moves without approval; no
  automatic pause when an agent's removals accumulate.
- **Recommendation**: add a cumulative removal threshold per file and per project over a rolling window (for example
  the same 20% / 2,000 characters over 24 hours); above it, further removals become pending actions and the grant
  pauses with a notification. Cap file deletes/moves without approval per grant per day (instance-configurable, low
  default). Consider requiring a git repository for any "without review" choice, or refusing those choices when the
  project has none.
- **Historical status**: new (no prior memory).

#### SEC-002 — Requests from other editors make the agent a confused deputy, and the requester is not recorded (Medium)

- **Location**: `specs/050-llm-agent-api/spec.md:590` (FR-094), `:581` (FR-092), User Story 10
- **OWASP**: A01:2025-Broken Access Control · **CWE**: CWE-441: Unintended Proxy or Intermediary ('Confused Deputy')
- **Severity rationale (Medium)**: when the user allows requests from other editors, editor B steers A's agent, which
  acts with A's grant. Today editors share most rights, but the agent's pending actions are approved "by the user
  whose agent asked" (`:826`): A sees a delete or push request from *their own* agent and cannot tell B asked for it.
  Audit records name the user, grant and agent (FR-072) but not the requesting member.
- **Recommendation**: record the requesting member on every agent request, and carry it onto the resulting
  suggestions, proposals, pending actions and audit records; show "asked by B" wherever A approves. Cap what the agent
  does for a request at the intersection of A's and B's effective permission (B's path view, B's role). Optionally,
  never let a request from another member lead to a pending push.

#### SEC-003 — Long-lived streams, change reports and presence are not explicitly re-authorized or path-filtered (Medium)

- **Location**: `specs/050-llm-agent-api/spec.md:648` (FR-067), `:639` (FR-063), `:646` (FR-066), `:494` (FR-021), `:482` (FR-014)
- **OWASP**: A01:2025-Broken Access Control · **CWE**: CWE-863: Incorrect Authorization
- **Severity rationale (Medium)**: FR-014 re-reads the role "at each request", but a Server-Sent Events stream is one
  request that lives for hours. Streams close on expiry and on policy "disabled", not explicitly on role downgrade,
  removal from the project, owner disconnect or path narrowing. FR-021 confines include resolution, search and listing
  to the grant's paths, but not events, change reports or "who is in a file and where", which can leak file names,
  activity and text outside the grant.
- **Recommendation**: authorize every event and change report against the current grant, role, policy and paths at
  delivery time; close streams on any change that narrows access; extend FR-021's confinement to events, change
  reports, presence and pending-action listings.

#### SEC-004 — Agent-supplied strings render in other people's UI without an untrusted-text rule (Medium)

- **Location**: `specs/050-llm-agent-api/spec.md:701` (FR-087), FR-036 (proposal title and rationale), FR-045 (reject reason), FR-086 (client names), FR-079–FR-083
- **OWASP**: A05:2025-Injection · **CWE**: CWE-79: Improper Neutralization of Input During Web Page Generation; CWE-451: User Interface Misrepresentation of Critical Information
- **Severity rationale (Medium)**: agents author proposal titles, rationales, replies, comment text and mention
  targets; clients carry names chosen by their registrant. These appear in rails, notifications, presence labels,
  the header list, the consent page and administration. FR-032 marks content *sent to* agents as untrusted; nothing
  states content *from* agents is rendered as untrusted text. A client named like a member or like the product itself
  ("AsciiDoCollab", "Rui Costa") can mislead consent and approval decisions.
- **Recommendation**: require all agent- and client-supplied strings to be rendered as plain text through the
  existing sanitizer (Principle VIII), with length limits; validate client names at registration and approval (no
  confusables of the product or of member names, unique per instance), and always show the client's host and the
  "AI" badge next to its name.

#### SEC-005 — Bulk accept can land hidden or structural changes nobody read (Medium)

- **Location**: `specs/050-llm-agent-api/spec.md:553` (FR-039, one click, no confirmation), `:545` (FR-038a, collapsed large diffs), FR-070 (200 suggestions per proposal)
- **OWASP**: A06:2025-Insecure Design · **CWE**: CWE-1007: Insufficient Visual Distinction of Homoglyphs Presented to User; CWE-451
- **Severity rationale (Medium)**: a prompt-injected agent can hide a change inside a 200-suggestion proposal or a
  collapsed rewrite: zero-width or bidirectional control characters (Trojan Source), an added `include::`, a
  passthrough/raw block, an attribute redefinition, or an external link. "Accept all" applies it under the editor's
  name (FR-043). Include confinement and the preview sanitizer limit damage, but content integrity and later git
  pushes carry it on.
- **Recommendation**: show invisible and bidirectional characters visibly in every suggestion diff; flag suggestions
  that add or change include directives, passthrough/raw blocks, attribute definitions or external URLs; leave
  flagged suggestions out of "Accept all" (accepted one by one) and say so in the bulk result.

### Missing controls

#### SEC-006 — Device authorization grant lacks code expiry, attempt limits and anti-phishing wording (Medium)

- **Location**: `specs/050-llm-agent-api/spec.md:465` (FR-004), FR-085
- **OWASP**: A07:2025-Authentication Failures · **CWE**: CWE-307: Improper Restriction of Excessive Authentication Attempts · **MITRE**: T1566 Phishing, T1528 Steal Application Access Token
- **Severity rationale (Medium)**: device-code phishing is the known weakness of RFC 8628: an attacker starts a flow
  and persuades the victim to enter the code, receiving a grant on the victim's projects. The spec sets no user-code
  lifetime, single use, entry attempt limit or warning text.
- **Recommendation**: user codes expire within 10 minutes and are single use; code entry is rate-limited per session
  and per IP with lockout; the verification page shows the client, its approval state and when the code was issued,
  and warns to enter only a code shown by a device the user is using right now.

#### SEC-007 — OAuth and agent endpoints are not bound to the constitution's configurable rate-limit rule (Medium)

- **Location**: `specs/050-llm-agent-api/spec.md:655` (FR-069); `.specify/memory/security_constitution.md:73-84`
- **OWASP**: A06:2025-Insecure Design · **CWE**: CWE-770: Allocation of Resources Without Limits or Throttling
- **Severity rationale (Medium)**: the constitution requires unauthenticated and credential endpoints to be limited
  with configurable `rateLimitMax`/`rateLimitWindow` pairs and a documented 429. FR-069 separates agent buckets from
  the user's but does not name the authorization, token, device authorization, device verification, registration,
  revocation and introspection endpoints.
- **Recommendation**: list each of these endpoints with a configurable limit in the plan's contracts, plus
  per-grant and per-client limits on the agent interface and live-stream connection limits.

#### SEC-008 — Idempotency keys are not scoped (Low)

- **Location**: `specs/050-llm-agent-api/spec.md:610` (FR-055)
- **OWASP**: A01:2025-Broken Access Control · **CWE**: CWE-639: Authorization Bypass Through User-Controlled Key
- **Severity rationale (Low)**: "the second answer equals the first" — if keys are global, a second grant reusing a key
  receives the first grant's stored response. Keys are usually random, so exploitation is unlikely.
- **Recommendation**: scope stored responses to grant + method + route; a key from another grant is a fresh key.

#### SEC-010 — No maximum grant lifetime or idle expiry (Low)

- **Location**: `specs/050-llm-agent-api/spec.md:461` (FR-002)
- **OWASP**: A07:2025-Authentication Failures · **CWE**: CWE-613: Insufficient Session Expiration · **MITRE**: T1550.001 Application Access Token
- **Recommendation**: an instance-configurable maximum grant lifetime (the mockups assume 90 days) and automatic
  revocation after a period unused; an absolute lifetime for renewal credentials.

#### SEC-011 — OAuth hardening details implied by "OAuth 2.1" are not stated (Low)

- **Location**: `specs/050-llm-agent-api/spec.md:734` (FR-074, FR-075)
- **OWASP**: A07:2025-Authentication Failures · **CWE**: CWE-346: Origin Validation Error
- **Recommendation**: state exact redirect URI matching, authorization-response issuer identification (RFC 9207) to
  prevent mix-up, PKCE for every client including confidential ones, a DPoP proof replay check with server nonces,
  and that the consent approval is a browser route under the existing origin check.

### Unsafe assumptions

#### SEC-009 — Members whose content starts leaving are not told (Low)

- **Location**: `specs/050-llm-agent-api/spec.md:507` (FR-027); Principle X
- **OWASP**: A06:2025-Insecure Design · **CWE**: CWE-359: Exposure of Private Personal Information to an Unauthorized Actor
- **Severity rationale (Low)**: the owner's opt-in is the consent mechanism, but FR-027 notifies only members who have
  agents. Co-authors whose text may now go to third-party providers learn only from the dashboard badge.
- **Recommendation**: notify every member when a project leaves "disabled", and show the policy in the project header.

#### SEC-012 — The edge CSP's `form-action 'self'` blocks the consent redirect (Informational)

- **Location**: `docker/Caddyfile:88`; FR-074 (authorization code redirect)
- **OWASP**: A02:2025-Security Misconfiguration · **CWE**: CWE-1021: Improper Restriction of Rendered UI Layers or Frames
- **Note**: the existing CSP (`frame-ancestors 'none'`, which already prevents consent clickjacking) also sets
  `form-action 'self'`, which browsers apply to the redirect after a form submit to a client's `redirect_uri`. The
  risk is that implementation relaxes the global CSP. The plan must scope any exception to the consent route or
  navigate to the redirect from script after the approval call.

#### SEC-013 — Security constitution amendment and Constitution Check entries are prerequisites (Informational)

- **Location**: `specs/050-llm-agent-api/spec.md:811`; `.specify/memory/security_constitution.md:24`
- **Note**: the constitution names session authentication as the standard; the amendment for delegated agent
  credentials, the egress-consent mechanism (Principle X) and the "no revert, git is the history" integrity tradeoff
  must be recorded in the plan's Constitution Check before implementation.

#### SEC-014 — "Marked as untrusted" is advisory for a model (Informational)

- **Location**: `specs/050-llm-agent-api/spec.md:530` (FR-032), `:581` (FR-092)
- **OWASP**: A06:2025-Insecure Design · **CWE**: CWE-1039: Automated Recognition Mechanism with Inadequate Detection or Handling of Adversarial Input Perturbations
- **Note**: labelling content does not stop prompt injection; the structural controls (live permission cap, review,
  thresholds, quotas, no agent-triggered requests) are the real defence. Record this as accepted residual risk; it is
  why SEC-001 and SEC-005 matter.

## Confirmed secure patterns

- Effective permission is the live intersection of grant, current role, project policy and instance setting, re-read
  when a write lands (FR-013, FR-014); global admin rights never apply to agents (FR-017).
- No scope exists for members, settings, credentials, git remotes, clone/delete/archive, account or administration (FR-018).
- Projects start disabled (FR-025); owner and instance kill switches act on the next request (FR-023, FR-028).
- Short-lived, sender-constrained (DPoP) credentials with rotating renewal and reuse revocation (FR-005, FR-006);
  hashed storage, never logged (FR-009); no long-lived personal tokens (FR-012).
- Browser cookies refused on the agent interface and agent credentials refused on browser routes (FR-008).
- Out-of-grant resources answer "not found" (FR-020); include resolution, search and listing confined to the grant (FR-021).
- Only display names reach agents (FR-033).
- Agents can never accept or reject suggestions (FR-044); approvals re-check every condition at execution (FR-060);
  pushes need re-authentication and never rewrite history.
- No unconditional whole-file write; anchored, versioned, atomic batches; idempotent retries (FR-050–FR-055).
- Agent rate limits never consume the user's own limits (FR-069); quotas pause runaway agents (FR-070).
- Agents cannot trigger other agents, preventing loops (FR-095).
- Edge CSP already sets `frame-ancestors 'none'`, preventing clickjacking of the consent page.

## Architecture Guard

Not run in this pass. `/speckit-architecture-guard-ag-review-artifacts` is available and is most useful once
`plan.md` exists.

## Action plan

1. Before `/speckit-plan`: resolve SEC-001 in the spec (cumulative threshold, daily cap on unreviewed deletes, and
   whether "without review" choices require a git repository), and add SEC-002–SEC-006 as requirements.
2. In the plan: SEC-007, SEC-008, SEC-010–SEC-013 belong in contracts and the Constitution Check.
3. Re-run this review on `plan.md`, then `/speckit-security-review-tasks` on `tasks.md`.

## Decisions (2026-12-20)

The project owner reviewed the proposed fixes.

| Finding | Decision | Where |
|---|---|---|
| SEC-001 | Partly accepted: changes without review need a git repository; the cumulative threshold and daily delete cap were declined | `spec.md` FR-028a; residual risk in `security-constraints.md` |
| SEC-002 | Partly accepted: the requesting member is recorded and shown; the permission cap and push rule were declined | `spec.md` FR-094, FR-072 |
| SEC-003 | Partly accepted: events, change reports and presence never cross the grant; streams close at once when access is revoked; per-event re-authorization was declined | `spec.md` FR-021, FR-010a |
| SEC-004 | Partly accepted: agent and client text renders as untrusted plain text; client-name validation was declined | `spec.md` FR-088b |
| SEC-005 | Partly accepted: invisible and bidirectional characters are shown; flagging structural changes was declined | `spec.md` FR-038c |
| SEC-006 | Partly accepted: codes expire in 10 minutes, work once, and are attempt-limited; the anti-phishing page text was declined | `spec.md` FR-004 |
| SEC-009 | Accepted | `spec.md` FR-027 |
| SEC-010 | Accepted | `spec.md` FR-002a |
| SEC-007, SEC-008, SEC-011–SEC-014 | Accepted for the plan | `security-constraints.md` |

Declined parts are recorded as accepted risks in `security-constraints.md`. The same session added binary-file
download and upload for agents and MCP (FR-098–FR-102); their constraints are in `security-constraints.md` and they
need review with the plan.

## INDEX.md row

```text
| specs/050-llm-agent-api/security-review-spec.md | plan | 2026-12-20 | HIGH | C:0 H:1 M:6 L:4 | A01,A02,A05,A06,A07 |
```
