---
document_type: security-review
review_type: plan
assessment_date: 2026-12-20
codebase_analyzed: asciidocollab — specs/050-llm-agent-api (plan stage)
total_files_analyzed: 12
total_findings: 10
overall_risk: HIGH
critical_count: 0
high_count: 1
medium_count: 6
low_count: 2
informational_count: 1
owasp_categories: [A01, A04, A05, A07]
cwe_ids: [CWE-441, CWE-613, CWE-200, CWE-346, CWE-79, CWE-22, CWE-345, CWE-307, CWE-212]
asvs_version: unknown
asvs_requirements: []
mitre_techniques: [T1528, T1550.001, T1189]
coverage_complete: false
coverage_caveats:
  - "Plan-stage review: no implementation exists yet; findings are design gaps, not verified vulnerabilities."
  - "No security-review.yml configuration and no Flash-Mem backend; the spec-stage review and security-constraints.md were used as historical context."
  - "ASVS requirement identifiers were not mapped: no ASVS version is pinned in the project."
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

# Security review — implementation plan, Safe API for LLM Agents

## Executive summary

The plan carries every constraint from the specification-stage review (`security-constraints.md`): per-endpoint OAuth
limits, no request keys (a lost answer is resolved by re-reading), exact redirects with RFC 9207 and PKCE for everyone, the unchanged CSP, the
constitution amendment, and the binary-file rules. The credential design is sound. Tokens are opaque, hashed and
DPoP-bound, and refresh tokens rotate with reuse detection. Permission is evaluated live, twice.

One design choice is **High**: the MCP token exchange makes `apps/mcp` hold `/agent/v1` tokens bound to its own key
for every connected user, and the contracts disagree on whose key that is. Six **Medium** gaps need a decision before
tasks are written:

- Stream revocation across API replicas.
- Introspection scoping.
- DPoP `htu` behind the proxy.
- A denylist-based SVG check.
- Move destinations and the grant's paths.
- Trusting the client's report of an accepted suggestion.

These findings are numbered **PSEC-001 to PSEC-010**, to keep them apart from the specification review's SEC-001 to
SEC-014.

## Artifacts reviewed

- `plan.md`
- `research.md` (D1–D23)
- `data-model.md`
- `contracts/oauth.md`, `contracts/agent-api.md`, `contracts/mcp.md`, `contracts/internal-collab.md`,
  `contracts/browser-api.md`
- `quickstart.md`
- `security-constraints.md`, `security-review-spec.md`
- `.specify/memory/security_constitution.md` (1.3.0)

## Findings

### Design gaps

#### PSEC-001 — MCP server becomes a confused deputy holding every user's agent-API tokens (High)

- **Location**:
  - `research.md` D16: "calls the agent API over HTTP with its own DPoP key".
  - `contracts/oauth.md`, token exchange row: "for the same grant and key".
  - `contracts/mcp.md`.
- **OWASP / CWE**: A07:2025 Authentication Failures / CWE-441 (Unintended Proxy or Intermediary).
- **Problem**:
  - After the exchange, `apps/mcp` holds `AGENT_API` tokens for every connected user, bound to one server-side key.
    A compromise of that process, or of that one key, yields live access to every user's grants. The user's own
    DPoP binding protects nothing past the MCP hop.
  - The two artifacts contradict each other on whose key the exchanged token is bound to. Binding it to the agent's
    key is impossible, because the MCP server never holds the agent's private key.
  - The exchange is not limited to `apps/mcp`: any client presenting an `MCP` token could call it.
- **Fix**:
  - Restrict token exchange to one registered confidential actor (`apps/mcp`) that authenticates over the internal
    network (the existing mTLS pattern) and appears as `act` (RFC 8693) in the issued token.
  - The exchanged token is bound to the MCP server's key, lives at most 5 minutes, is never refreshable, is held only
    in memory for the MCP session, and is revoked when the subject token is.
  - Audit records carry `via: mcp`.
  - Correct `contracts/oauth.md` to match.
- **Status**: Decided, then simplified after the architecture review: the exchange stays open to any caller because the result can never be broader than the subject token; it requires the agent's forwarded DPoP proof, is bound to the caller's key, lasts at most 5 minutes, has no refresh, is memory-only in `apps/mcp`, and dies with the subject token (research D16, `contracts/oauth.md`, `contracts/mcp.md`).

#### PSEC-002 — "Streams close at once" holds only on the replica that processed the revocation (Medium)

- **Location**: `research.md` D14 (re-check every 30 s on other replicas).
- **OWASP / CWE**: A07:2025 / CWE-613 (Insufficient Session Expiration).
- **Problem**: FR-010a and the decision on SEC-003 promise immediate closing. With two API replicas, a stream on the
  other replica keeps delivering events for up to 30 s after a revoke, disable or removal.
- **Fix**: Choose one:
  - (a) Publish revocations through Postgres `LISTEN/NOTIFY`, which needs no new service.
  - (b) Record "single API replica" as a deployment constraint for this feature.
  - (c) Accept the 30 s window explicitly and amend FR-010a's wording.
- **Status**: Decided: accept the 30 s window on other replicas; FR-010a reworded. Accepted risk, revisit if the API runs more than one replica in production.

#### PSEC-003 — Introspection is not scoped to the caller's own tokens (Medium)

- **Location**: `contracts/oauth.md`, introspection row.
- **OWASP / CWE**: A01:2025 Broken Access Control / CWE-200.
- **Problem**: Any confidential client can learn the user, scopes, projects and paths of any token it sees, including
  tokens issued to other clients.
- **Fix**:
  - Return `{ active: false }` unless the token was issued to the calling client (or, for `apps/mcp`, to the MCP
    audience).
  - Rate-limit by client.
  - Audit every introspection.
- **Status**: Decided: fix as proposed. Applied to `contracts/oauth.md`.

#### PSEC-004 — DPoP `htu` check behind the Caddy edge is unspecified (Medium)

- **Location**: `research.md` D2 ("checks … `htm`, `htu` …").
- **OWASP / CWE**: A07:2025 / CWE-346 (Origin Validation Error).
- **Problem**:
  - The API sees an internal URL. Building the expected `htu` from the request's `Host` or `X-Forwarded-*` headers
    lets a client choose the URL it is checked against.
  - Rejecting valid proofs instead breaks every agent.
- **Fix**:
  - Compute the expected `htu` from the configured public base URL (`config.api.frontendUrl` or a new
    `agent.publicBaseUrl`) plus the route path, ignoring the query string and fragment (RFC 9449 §4.3).
  - Never compute it from request headers.
  - The same base URL feeds `issuer` and the RFC 9728 `resource`.
- **Status**: Decided: fix, using the existing `ASCIIDOCOLLAB_API_FRONTEND_URL` (no new setting). Applied to research D2, `contracts/oauth.md`.

#### PSEC-005 — The SVG upload check is a denylist (Medium)

- **Location**: `research.md` D15 ("no `<script>`, event-handler attributes, or external references").
- **OWASP / CWE**: A05:2025 Injection / CWE-79.
- **Problem**:
  - Denylists miss `javascript:` in `href`/`xlink:href`, `<foreignObject>` HTML, `<use>` pointing at data URIs, CSS
    `url()`, `<animate>`/`<set>` changing `href`, and entity tricks.
  - `GET /projects/:id/images/*` serves SVG **inline** on the app origin (verified in
    `apps/api/src/routes/projects/assets.ts`). An agent can now upload an SVG that people then open, so an agent
    becomes a new path for stored XSS. This also affects people's uploads, which predate this feature.
- **Fix**:
  - Validate SVG against an element and attribute **allowlist** with no URL-valued attribute except a same-document
    `#fragment`.
  - Also serve the inline image route with `Content-Security-Policy: sandbox; default-src 'none'; style-src
    'unsafe-inline'` and `nosniff`, so a missed vector is inert.
- **Status**: Decided: an uploaded SVG is checked against an allowlist and refused if it fails, never modified; every SVG, including ones from git, is served with CSP `sandbox` and `nosniff`; nothing renders SVGs on the server or in the background; the browser displays them as today, through `<img>` (FR-099, research D15).

#### PSEC-006 — A move's destination is not required to be inside the grant's paths (Medium)

- **Location**: `contracts/agent-api.md` (`POST …/move { newPath }`, `POST …/files`, `POST …/uploads ?path=`).
- **OWASP / CWE**: A01:2025 / CWE-22 (path confinement).
- **Problem**: The contracts confine the source file but say nothing about the target. An agent limited to
  `drafts/**` could move a file out to a path its grant does not cover, or create files outside its patterns.
- **Fix**:
  - The source **and** the destination of a move, and the path of a create or upload, must match the grant's
    patterns.
  - The destination is checked with the same resolver as reads.
  - State this in the contracts and in `AgentAuthorizer`.
- **Status**: Decided: fix as proposed. Applied to FR-059a, research D5, `contracts/agent-api.md`.

### Unsafe assumptions

#### PSEC-007 — Accept outcomes trust the client's report (Medium)

- **Location**: `research.md` D9 (reserve → local transaction → `commit` with `applied`/`outdated`);
  `contracts/browser-api.md`.
- **OWASP / CWE**: A04:2025 Insecure Design / CWE-345 (Insufficient Verification of Data Authenticity).
- **Problem**: The server records "accepted" and the agent attribution from what the browser says it applied.
  - A modified client can mark a suggestion accepted while applying different text, and the audit and the change
    markers will attribute that text to the agent.
  - It can also report "outdated" and notify the agent falsely.
  - The editor could type the text anyway; the harm is **misattribution** in the audit and markers people rely on to
    decide what to recover from git.
- **Fix**: On `commit`, collab confirms through the revision journal (`changes-since` from the reservation version)
  that a revision by this user contains the suggestion's replacement at the anchor. Only a confirmed apply records
  "accepted" and creates the agent change marker. Otherwise it is recorded as "accepted by <user>, not verified".
- **Status**: Resolved by redesign: collab applies every accept to the live document, so the server never trusts a browser's report; the accepting person is the author (no agent change marker) and decided suggestions are deleted. Applied to FR-041 to FR-045, research D9, D12, data model, contracts.

### Missing controls

#### PSEC-008 — Re-authentication for push has a rate limit but no lockout (Low)

- **Location**: `contracts/browser-api.md` (`POST /auth/reauthenticate`).
- **OWASP / CWE**: A07:2025 / CWE-307.
- **Problem**: A stolen session could guess the password through this route. The constitution requires a lockout
  after repeated failures.
- **Fix**:
  - Reuse the sign-in failure telemetry (`AuthAttemptTelemetry`) and its lockout.
  - On lockout, end the session.
- **Status**: Decided: fix as proposed. Applied to `contracts/browser-api.md`.

#### PSEC-009 — Idempotency records keep response bodies after the grant ends (Low)

- **Location**: `research.md` D8; `data-model.md` IdempotencyRecord.
- **OWASP / CWE**: A04:2025 / CWE-212 (Improper Removal of Sensitive Information).
- **Problem**: Responses to writes can include document text (conflict reports return the current text). They stay
  for 24 h, even after revocation or the project being disabled.
- **Fix**:
  - Delete the grant's records when it is revoked.
  - Store conflict responses without the `current` text; a replay re-reads it.
- **Status**: Resolved by removal: request keys and saved replies are dropped (FR-055, research D8); a lost answer is resolved by re-reading.

### Informational

#### PSEC-010 — The residual window between the second check and the Yjs transaction is recorded (Info)

- **Location**: `research.md` D5.
- **Assessment**: Bounded by one internal call (5 s timeout). Acceptable when documented as residual risk, next to the
  accepted SEC-001 to SEC-006.
- **Status**: Decided: recorded as accepted residual risk (research D5).

## Confirmed secure patterns

- Opaque, sha256-hashed, DPoP-bound tokens with 10-minute access lifetime and rotating refresh tokens with reuse →
  grant revocation (D2).
- The replay cache in Postgres with unique keys, not in memory (D3).
- The agent scope refuses cookies and `Origin`; browser routes read only the session (D4).
- One domain `AgentAuthorizer`, with refusals audited through the existing `recordAuthorizationDenial`, and identical
  404s outside the grant (D5).
- No whole-file write; edits are anchored, expected-text and atomic, carried over a journal; an edit older than the
  journal is refused rather than guessed at (D6–D7).
- Idempotency keyed by grant + method + route + key, with a body hash (D8, SEC-008).
- A single upload path, now with content sniffing for everyone (D15).
- MCP as a pure HTTP client of the agent API (D16), subject to PSEC-001.
- The redact list, the nonce secret in the environment, the instance off by default, the projects disabled by default.
- The constitution amendment is drafted in the plan (SEC-013).

## Architecture Guard

The plan-stage violation scan ran alongside this review. Its findings are architectural:

- The carry-over algebra is imported across apps.
- The relative-position anchor is missing from the internal edit contract.
- The match rule is duplicated between web and collab.
- The mirror parity test is not extended.
- The plan uses 409 versus 423 for git-in-progress.
- An asset read writes the database.

None changes this review's severities. PSEC-007's fix depends on the relative-position anchor being added.

## Action plan and next steps

1. Decide on PSEC-001 to PSEC-009 (fix or accept). Fixes change `research.md` and the contracts before `/speckit-tasks`.
2. A High finding is open: run `/speckit-security-review-followup` to turn the accepted fixes into tasks, or fold them
   into the plan directly.
3. **Durable memory**: none captured. Candidate: "Inline SVG on the app origin is a stored-XSS path; serve the image
   route sandboxed." Capture only on approval.

```text
| specs/050-llm-agent-api/security-review-plan.md | plan | 2026-12-20 | HIGH | C:0 H:1 M:6 L:2 | A01,A04,A05,A07 |
```
