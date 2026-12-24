"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, Unplug } from "lucide-react";
import type { ConnectableAgentDto, ProjectAgentDto, ProjectAgentPolicyDto, UpdateProjectAgentPolicyInput } from "@asciidocollab/shared";
import type { ProjectAgentDeleteMoveChoice, ProjectAgentPolicyMode } from "@asciidocollab/primitives";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Stepper, StepperValue } from "@/components/ui/stepper";
import { ConfirmationDialog } from "@/components/confirmation-dialog";
import { DELETE_MOVE_WORDS, POLICY_MODE_EXPLANATION } from "@/components/agents/agent-policy-words";
import { usePagedList } from "@/hooks/use-paged-list";
import { agentPolicyApi } from "@/lib/api/agent-policy";
import type { ProjectAgentFilters } from "@/lib/api/agent-policy";

/** The statement every choice applied without review carries. */
export const NO_UNDO_STATEMENT = "AsciiDoCollab cannot undo this; git is the only way back.";

/** Why a review-free choice is unavailable. */
const NEEDS_GIT = "Connect a git repository first";

/** The editable part of the policy. */
type PolicyDraft = Omit<ProjectAgentPolicyDto, "gitConnected" | "updatedAt">;

const MODE_OPTIONS: ReadonlyArray<{ value: ProjectAgentPolicyMode; label: string; description: string }> = [
  { value: "DISABLED", label: "Off", description: POLICY_MODE_EXPLANATION.DISABLED },
  { value: "SUGGEST_ONLY", label: "Suggest only", description: POLICY_MODE_EXPLANATION.SUGGEST_ONLY },
  { value: "ALLOWED", label: "Allowed", description: POLICY_MODE_EXPLANATION.ALLOWED },
];

const STATE_OPTIONS = [
  { value: "", label: "Any state" },
  { value: "ACTIVE", label: "Active" },
  { value: "PAUSED", label: "Paused" },
] as const;

/**
 * Turns a failed request into a sentence for the section.
 *
 * @param error - What the request threw.
 * @param what - What was being done.
 * @returns A sentence naming what failed, with the reason when there is one.
 */
function failureMessage(error: unknown, what: string): string {
  return error instanceof Error && error.message !== "" ? `Could not ${what}: ${error.message}` : `Could not ${what}.`;
}

/**
 * Copies the editable fields out of a loaded policy.
 *
 * @param policy - The policy as the server answered it.
 * @returns The form's starting values.
 */
function draftOf(policy: ProjectAgentPolicyDto): PolicyDraft {
  return {
    mode: policy.mode,
    allowDirectEdits: policy.allowDirectEdits,
    allowNewFiles: policy.allowNewFiles,
    allowGitCommits: policy.allowGitCommits,
    allowPushRequests: policy.allowPushRequests,
    deleteMove: policy.deleteMove,
    deletionThresholdPercent: policy.deletionThresholdPercent,
    deletionThresholdChars: policy.deletionThresholdChars,
    allowedClientIds: policy.allowedClientIds,
  };
}

/**
 * Lists the fields the owner changed, so the request carries only those.
 *
 * @param saved - The policy as loaded.
 * @param draft - The form's values.
 * @returns The change; empty when nothing changed.
 */
function changesOf(saved: PolicyDraft, draft: PolicyDraft): UpdateProjectAgentPolicyInput {
  const differs = (key: keyof PolicyDraft): boolean => JSON.stringify(saved[key]) !== JSON.stringify(draft[key]);
  return {
    ...(differs("mode") ? { mode: draft.mode } : {}),
    ...(differs("allowDirectEdits") ? { allowDirectEdits: draft.allowDirectEdits } : {}),
    ...(differs("allowNewFiles") ? { allowNewFiles: draft.allowNewFiles } : {}),
    ...(differs("allowGitCommits") ? { allowGitCommits: draft.allowGitCommits } : {}),
    ...(differs("allowPushRequests") ? { allowPushRequests: draft.allowPushRequests } : {}),
    ...(differs("deleteMove") ? { deleteMove: draft.deleteMove } : {}),
    ...(differs("deletionThresholdPercent") ? { deletionThresholdPercent: draft.deletionThresholdPercent } : {}),
    ...(differs("deletionThresholdChars") ? { deletionThresholdChars: draft.deletionThresholdChars } : {}),
    ...(differs("allowedClientIds") ? { allowedClientIds: draft.allowedClientIds } : {}),
  };
}

/** Props of a labelled check box. */
interface ChoiceProperties {
  /** What the box allows. */
  label: string;
  /** Said under the label. */
  hint?: string;
  /** Whether it is on. */
  checked: boolean;
  /** Why it cannot be changed, or null. */
  unavailable?: string | null;
  /**
   * Called with the new value.
   *
   * @param checked - Whether it is now on.
   */
  onChange: (checked: boolean) => void;
}

/**
 * One switch of the policy, as a labelled check box with its explanation.
 *
 * @param props - The label, the value and the reason it is unavailable.
 * @returns The labelled box.
 */
function Choice({ label, hint, checked, unavailable = null, onChange }: ChoiceProperties) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        className="mt-0.5 h-4 w-4 rounded border-input"
        checked={checked}
        aria-disabled={unavailable !== null}
        onChange={(event) => {
          if (unavailable === null) onChange(event.target.checked);
        }}
      />
      <span>
        <span className="font-medium">{label}</span>
        {hint !== undefined && <span className="block text-muted-foreground">{hint}</span>}
        {unavailable !== null && <span className="block text-muted-foreground">Unavailable: {unavailable}.</span>}
      </span>
    </label>
  );
}

/** Props of the policy form. */
interface PolicyFormProperties {
  /** The project. */
  projectId: string;
  /** False while the project is archived. */
  canEdit: boolean;
}

/**
 * The owner's policy form: the mode with what each means, the switches allowed agents get, the choices
 * applied without review (only with a git repository, each saying that only git undoes it), the
 * deletion threshold, and which agents may connect at all.
 *
 * @param props - The project and whether it can be changed.
 * @returns The loaded form, or its loading line or error.
 */
function PolicyForm({ projectId, canEdit }: PolicyFormProperties) {
  const [policy, setPolicy] = useState<ProjectAgentPolicyDto | null>(null);
  const [draft, setDraft] = useState<PolicyDraft | null>(null);
  const [candidates, setCandidates] = useState<ConnectableAgentDto[] | null>(null);
  const [candidatesError, setCandidatesError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        const loaded = await agentPolicyApi.policy(projectId);
        if (!current) return;
        setPolicy(loaded);
        setDraft(draftOf(loaded));
      } catch (error) {
        if (current) setLoadError(failureMessage(error, "load the agent policy"));
      }
      try {
        const approved = await agentPolicyApi.connectableAgents(projectId);
        if (current) setCandidates(approved);
      } catch (error) {
        // The list then offers only the agents already allowed.
        if (current) setCandidatesError(failureMessage(error, "load the approved agents"));
      }
    })();
    return () => {
      current = false;
    };
  }, [projectId]);

  if (loadError !== null) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {loadError}
      </p>
    );
  }
  if (policy === null || draft === null) return <p className="text-sm text-muted-foreground">Loading the agent policy…</p>;

  const change = changesOf(draftOf(policy), draft);
  const changed = Object.keys(change).length > 0;
  const noGit = policy.gitConnected ? null : NEEDS_GIT;
  const update = (patch: Partial<PolicyDraft>) => {
    setSaved(false);
    setDraft({ ...draft, ...patch });
  };
  const allowedIds = draft.allowedClientIds;
  const approved = candidates ?? [];
  const listed = [
    ...approved,
    ...(allowedIds ?? []).filter((id) => !approved.some((candidate) => candidate.id === id)).map((id) => ({ id, name: `Agent ${id}` })),
  ];

  let saveReason: string | null = null;
  if (!canEdit) saveReason = "The project is archived";
  else if (!changed) saveReason = "Change a choice first";

  async function save() {
    setSaving(true);
    setSaveError(null);
    try {
      const next = await agentPolicyApi.updatePolicy(projectId, change);
      setPolicy(next);
      setDraft(draftOf(next));
      setSaved(true);
    } catch (error) {
      setSaveError(failureMessage(error, "save the agent policy"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Select<ProjectAgentPolicyMode>
          aria-label="What agents may do"
          layout="hug"
          value={draft.mode}
          onChange={(mode) => update({ mode })}
          options={MODE_OPTIONS}
        />
        <p className="text-sm text-muted-foreground">{POLICY_MODE_EXPLANATION[draft.mode]}</p>
        <p className="text-xs text-muted-foreground">Off is the default: no agent works in a project until an owner chooses otherwise.</p>
      </div>

      {draft.mode === "ALLOWED" && (
        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold">Allowed agents may</legend>
          <Choice label="Create files" checked={draft.allowNewFiles} onChange={(allowNewFiles) => update({ allowNewFiles })} />
          <Choice label="Commit to git" checked={draft.allowGitCommits} onChange={(allowGitCommits) => update({ allowGitCommits })} />
          <Choice
            label="Ask for a push"
            hint="A person always approves a push."
            checked={draft.allowPushRequests}
            onChange={(allowPushRequests) => update({ allowPushRequests })}
          />
          <div className="space-y-3 rounded-md border p-3">
            <p className="text-sm font-medium">Applied without review. {NO_UNDO_STATEMENT}</p>
            <Choice
              label="Edit text directly"
              hint="Otherwise every edit is a suggestion a person accepts."
              checked={draft.allowDirectEdits}
              unavailable={draft.allowDirectEdits ? null : noGit}
              onChange={(allowDirectEdits) => update({ allowDirectEdits })}
            />
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-medium">Delete and move files</span>
              <Select<ProjectAgentDeleteMoveChoice>
                aria-label="Delete and move files"
                layout="hug"
                value={draft.deleteMove}
                onChange={(deleteMove) => update({ deleteMove })}
                options={[
                  { value: "NEVER", label: DELETE_MOVE_WORDS.NEVER },
                  { value: "WITH_APPROVAL", label: DELETE_MOVE_WORDS.WITH_APPROVAL },
                  {
                    value: "WITHOUT_APPROVAL",
                    label: DELETE_MOVE_WORDS.WITHOUT_APPROVAL,
                    description: NO_UNDO_STATEMENT,
                    unavailable: draft.deleteMove === "WITHOUT_APPROVAL" ? null : noGit,
                  },
                ]}
              />
            </div>
          </div>
          <div className="space-y-2 text-sm">
            <p className="font-medium">An edit waits for approval when it removes more than</p>
            <div className="flex flex-wrap items-center gap-3">
              <Stepper
                decrease={{ label: "Lower the share", onStep: () => update({ deletionThresholdPercent: Math.max(1, draft.deletionThresholdPercent - 1) }) }}
                increase={{ label: "Raise the share", onStep: () => update({ deletionThresholdPercent: Math.min(100, draft.deletionThresholdPercent + 1) }) }}
              >
                <StepperValue
                  label="Share of a file"
                  value={draft.deletionThresholdPercent}
                  min={1}
                  max={100}
                  largeStep={10}
                  text={`${draft.deletionThresholdPercent} %`}
                  onChange={(deletionThresholdPercent) => update({ deletionThresholdPercent })}
                />
              </Stepper>
              <span>of a file, or</span>
              <Stepper
                decrease={{ label: "Fewer characters", onStep: () => update({ deletionThresholdChars: Math.max(0, draft.deletionThresholdChars - 100) }) }}
                increase={{ label: "More characters", onStep: () => update({ deletionThresholdChars: draft.deletionThresholdChars + 100 }) }}
              >
                <StepperValue
                  label="Characters removed"
                  value={draft.deletionThresholdChars}
                  min={0}
                  max={1_000_000}
                  largeStep={1000}
                  text={`${draft.deletionThresholdChars} characters`}
                  onChange={(deletionThresholdChars) => update({ deletionThresholdChars })}
                />
              </Stepper>
            </div>
          </div>
        </fieldset>
      )}

      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">Which agents may connect</legend>
        <Select<"all" | "listed">
          aria-label="Which agents may connect"
          layout="hug"
          value={allowedIds === null ? "all" : "listed"}
          onChange={(which) => update({ allowedClientIds: which === "all" ? null : [] })}
          options={[
            { value: "all", label: "Every agent an administrator approved" },
            { value: "listed", label: "Only the agents chosen here" },
          ]}
        />
        {allowedIds !== null && (
          <div className="space-y-1">
            {candidatesError !== null && (
              <p role="alert" className="text-sm text-destructive">
                {candidatesError}
              </p>
            )}
            {candidates !== null && listed.length === 0 && (
              <p className="text-sm text-muted-foreground">No administrator has approved an agent yet, so none can be chosen; no agent may connect.</p>
            )}
            {listed.map((candidate) => (
              <Choice
                key={candidate.id}
                label={candidate.name}
                checked={allowedIds.includes(candidate.id)}
                onChange={(on) =>
                  update({ allowedClientIds: on ? [...allowedIds, candidate.id] : allowedIds.filter((id) => id !== candidate.id) })
                }
              />
            ))}
          </div>
        )}
      </fieldset>

      {saveError !== null && (
        <p role="alert" className="text-sm text-destructive">
          {saveError}
        </p>
      )}
      {saved && <p role="status" className="text-sm text-muted-foreground">Saved. Members were told.</p>}
      <Button busy={saving} disabledReason={saveReason} onClick={() => void save()}>
        Save the agent policy
      </Button>
    </div>
  );
}

/** Props of one connected agent's row. */
interface AgentRowProperties {
  /** The project. */
  projectId: string;
  /** The agent. */
  agent: ProjectAgentDto;
  /** Called once it is disconnected. */
  onDisconnected: () => void;
}

/**
 * One connected agent: its name, its member, its state and last use, and disconnect when allowed.
 *
 * @param props - The agent and what to do once it is gone.
 * @returns A list item with its disconnect confirmation.
 */
function AgentRow({ projectId, agent, onDisconnected }: AgentRowProperties) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function disconnect() {
    setBusy(true);
    setError(null);
    try {
      await agentPolicyApi.disconnect(projectId, agent.id);
      setConfirming(false);
      onDisconnected();
    } catch (error_) {
      setError(failureMessage(error_, "disconnect it"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex items-center gap-2 rounded-md border p-3 text-sm" aria-label={`${agent.agentName}, connected by ${agent.userName}`}>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <Bot aria-hidden="true" className="h-4 w-4" />
        <span className="font-medium">{agent.agentName}</span>
        <span className="text-muted-foreground">connected by {agent.own ? "you" : agent.userName}</span>
        <Badge variant={agent.state === "ACTIVE" ? "default" : "secondary"}>{agent.state === "ACTIVE" ? "Active" : "Paused"}</Badge>
        <span className="text-xs text-muted-foreground">last used {new Date(agent.lastUsedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</span>
      </div>
      {agent.allowedActions.includes("disconnect") && (
        <Button size="compact" variant="outline" opens="dialog" layout="end" onClick={() => setConfirming(true)}>
          Disconnect
        </Button>
      )}
      <ConfirmationDialog
        open={confirming}
        onOpenChange={setConfirming}
        icon={Unplug}
        title={`Disconnect ${agent.agentName} from this project?`}
        description={`${agent.agentName}, connected by ${agent.own ? "you" : agent.userName}, loses access to this project at once; its other projects stay.`}
        tone="destructive"
        risk="Connecting it to this project again needs a new consent."
        confirmLabel="Disconnect"
        loading={busy}
        error={error}
        onConfirm={disconnect}
      />
    </li>
  );
}

/** Says why the connected agents could not be loaded. */
function describeAgentsFailure(error: unknown): string {
  return failureMessage(error, "load the connected agents");
}

/**
 * The agents connected to the project: searchable, filterable by state and paged.
 *
 * @param props - The project.
 * @param props.projectId - The project whose agents are listed.
 * @returns The list.
 */
function ConnectedAgents({ projectId }: { projectId: string }) {
  const [filters, setFilters] = useState<ProjectAgentFilters>({ query: "", state: "" });
  const fetchAgents = useCallback((cursor: string | null) => agentPolicyApi.projectAgents(projectId, filters, cursor), [projectId, filters]);
  const { items: agents, total, hasMore, loading, error, showMore, reload } = usePagedList<ProjectAgentDto>(fetchAgents, describeAgentsFailure);

  const filtered = filters.query !== "" || filters.state !== "";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-48 flex-1">
          <Input
            className="h-9"
            aria-label="Search connected agents"
            placeholder="Search by agent or member"
            value={filters.query}
            onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value }))}
          />
        </div>
        <Select<ProjectAgentFilters["state"]>
          aria-label="State"
          layout="hug"
          value={filters.state}
          onChange={(state) => setFilters((current) => ({ ...current, state }))}
          options={STATE_OPTIONS}
        />
      </div>
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        {agents.length} of {total} shown
      </p>
      <ul className="space-y-2" aria-label="Connected agents">
        {agents.map((agent) => (
          <AgentRow key={agent.id} projectId={projectId} agent={agent} onDisconnected={() => void reload()} />
        ))}
      </ul>
      {loading && <p className="text-sm text-muted-foreground">Loading the connected agents…</p>}
      {!loading && agents.length === 0 && error === null && (
        <p className="text-sm text-muted-foreground">{filtered ? "No agent matches." : "No agent is connected to this project."}</p>
      )}
      {hasMore && (
        <Button size="compact" variant="outline" busy={loading} onClick={showMore}>
          Show more agents
        </Button>
      )}
    </div>
  );
}

/** Props of the AI agents section. */
interface AgentPolicySectionProperties {
  /** The project. */
  projectId: string;
  /** False while the project is archived. */
  canEdit: boolean;
}

/**
 * The project settings' owner-only AI agents section: the agent policy, and the agents connected now
 * with disconnect.
 *
 * @param props - The project and whether it can be changed.
 * @returns The policy card and the connected agents card.
 */
export function AgentPolicySection({ projectId, canEdit }: AgentPolicySectionProperties) {
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Agent policy</CardTitle>
          <CardDescription>What AI agents may do in this project. Every member sees the policy in the project header.</CardDescription>
        </CardHeader>
        <CardContent>
          <PolicyForm projectId={projectId} canEdit={canEdit} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Connected agents</CardTitle>
          <CardDescription>The agents members connected to this project. Disconnecting one leaves its other projects alone.</CardDescription>
        </CardHeader>
        <CardContent>
          <ConnectedAgents projectId={projectId} />
        </CardContent>
      </Card>
    </div>
  );
}
