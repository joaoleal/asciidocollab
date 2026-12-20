"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, Trash2 } from "lucide-react";
import type { InstanceAgentSettingsDto, UpdateInstanceAgentSettingsInput } from "@asciidocollab/shared";
import { AGENT_INSTANCE_DEFAULT_KEYS, type AgentInstanceDefaultKey, type AgentInstanceMode } from "@asciidocollab/primitives";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { ConfirmationDialog } from "@/components/confirmation-dialog";
import { agentPolicyApi } from "@/lib/api/agent-policy";
import type { AdminAgentClient } from "@/lib/api/agent-policy";

const MODE_OPTIONS: ReadonlyArray<{ value: AgentInstanceMode; label: string; description: string }> = [
  { value: "off", label: "Off", description: "Every agent is refused, whatever the projects allow. This is the default." },
  {
    value: "approval_required",
    label: "Approval required",
    description: "Every write or new file an agent makes becomes a request a person approves.",
  },
  { value: "on", label: "On", description: "Each project's owners decide what agents may do there." },
];

/** What each limit is, in words. */
const LIMIT_WORDS: Readonly<Record<AgentInstanceDefaultKey, string>> = {
  readMaxBytes: "Largest file read in one response (bytes)",
  batchMaxChanges: "Most changes in one batch",
  batchMaxBytes: "Largest batch (bytes)",
  searchMaxResults: "Most results of one search",
  editsPerDay: "Default edits per agent and day",
  openSuggestionsPerProject: "Default open suggestions per agent and project",
  suggestionsPerProposal: "Default suggestions per proposal",
  maxGrantLifetimeDays: "Longest grant a person may give (days)",
  idleRevokeDays: "Days without use before a grant is revoked",
  deletionThresholdPercent: "Default share of a file whose removal waits for approval (%)",
  deletionThresholdChars: "Default characters whose removal waits for approval",
};

const STATE_WORDS: Readonly<Record<string, string>> = { PENDING: "Waiting for approval", APPROVED: "Approved", SUSPENDED: "Suspended" };

/**
 * Turns a failed request into a sentence for the page.
 *
 * @param error - What the request threw.
 * @param what - What was being done.
 * @returns A sentence naming what failed, with the reason when there is one.
 */
function failureMessage(error: unknown, what: string): string {
  return error instanceof Error && error.message !== "" ? `Could not ${what}: ${error.message}` : `Could not ${what}.`;
}

/** The settings form's values: the limits as typed, so a half-typed number is not lost. */
interface SettingsDraft {
  mode: AgentInstanceMode;
  clientSelfRegistration: boolean;
  limits: Record<AgentInstanceDefaultKey, string>;
}

/**
 * Builds the form's starting values from the stored settings.
 *
 * @param settings - The settings as loaded.
 * @returns The form's values.
 */
function draftOf(settings: InstanceAgentSettingsDto): SettingsDraft {
  const typed = (key: AgentInstanceDefaultKey): string => String(settings.defaults[key]);
  return {
    mode: settings.mode,
    clientSelfRegistration: settings.clientSelfRegistration,
    limits: {
      readMaxBytes: typed("readMaxBytes"),
      batchMaxChanges: typed("batchMaxChanges"),
      batchMaxBytes: typed("batchMaxBytes"),
      searchMaxResults: typed("searchMaxResults"),
      editsPerDay: typed("editsPerDay"),
      openSuggestionsPerProject: typed("openSuggestionsPerProject"),
      suggestionsPerProposal: typed("suggestionsPerProposal"),
      maxGrantLifetimeDays: typed("maxGrantLifetimeDays"),
      idleRevokeDays: typed("idleRevokeDays"),
      deletionThresholdPercent: typed("deletionThresholdPercent"),
      deletionThresholdChars: typed("deletionThresholdChars"),
    },
  };
}

/**
 * Lists what changed, or the first limit that is not a whole number.
 *
 * @param settings - The settings as loaded.
 * @param draft - The form's values.
 * @returns The change, or the name of the limit to correct.
 */
function changeOf(settings: InstanceAgentSettingsDto, draft: SettingsDraft): { change: UpdateInstanceAgentSettingsInput } | { invalid: string } {
  const defaults: Partial<Record<AgentInstanceDefaultKey, number>> = {};
  for (const key of AGENT_INSTANCE_DEFAULT_KEYS) {
    const typed = draft.limits[key].trim();
    if (!/^\d+$/.test(typed)) return { invalid: LIMIT_WORDS[key] };
    const value = Number(typed);
    if (value !== settings.defaults[key]) defaults[key] = value;
  }
  return {
    change: {
      ...(draft.mode === settings.mode ? {} : { mode: draft.mode }),
      ...(draft.clientSelfRegistration === settings.clientSelfRegistration ? {} : { clientSelfRegistration: draft.clientSelfRegistration }),
      ...(Object.keys(defaults).length === 0 ? {} : { defaults }),
    },
  };
}

/**
 * The instance settings: the mode, client self-registration and the default limits, saved together.
 *
 * @returns The settings card, or its loading line or error.
 */
function InstanceSettings() {
  const [settings, setSettings] = useState<InstanceAgentSettingsDto | null>(null);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let current = true;
    agentPolicyApi
      .instanceSettings()
      .then((loaded) => {
        if (!current) return;
        setSettings(loaded);
        setDraft(draftOf(loaded));
      })
      .catch((error: unknown) => {
        if (current) setLoadError(failureMessage(error, "load the agent settings"));
      });
    return () => {
      current = false;
    };
  }, []);

  if (loadError !== null) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {loadError}
      </p>
    );
  }
  if (settings === null || draft === null) return <p className="text-sm text-muted-foreground">Loading the agent settings…</p>;

  const outcome = changeOf(settings, draft);
  let saveReason: string | null = null;
  if ("invalid" in outcome) saveReason = `Enter a whole number for: ${outcome.invalid}`;
  else if (Object.keys(outcome.change).length === 0) saveReason = "Change a setting first";
  const update = (patch: Partial<SettingsDraft>) => {
    setSaved(false);
    setDraft({ ...draft, ...patch });
  };

  async function save() {
    if ("invalid" in outcome) return;
    setSaving(true);
    setSaveError(null);
    try {
      const next = await agentPolicyApi.updateInstanceSettings(outcome.change);
      setSettings(next);
      setDraft(draftOf(next));
      setSaved(true);
    } catch (error) {
      setSaveError(failureMessage(error, "save the agent settings"));
    } finally {
      setSaving(false);
    }
  }

  const modeExplanation = MODE_OPTIONS.find((option) => option.value === draft.mode)?.description ?? "";

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Select<AgentInstanceMode>
          aria-label="Agents on this instance"
          layout="hug"
          value={draft.mode}
          onChange={(mode) => update({ mode })}
          options={MODE_OPTIONS}
        />
        <p className="text-sm text-muted-foreground">{modeExplanation}</p>
        <p className="text-xs text-muted-foreground">Turning agents off closes every agent connection at once; grants are kept.</p>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4 rounded border-input"
          checked={draft.clientSelfRegistration}
          onChange={(event) => update({ clientSelfRegistration: event.target.checked })}
        />
        <span>
          <span className="font-medium">Let agents register themselves</span>
          <span className="block text-muted-foreground">A self-registered agent waits for an administrator&apos;s approval before anyone can connect it.</span>
        </span>
      </label>
      <fieldset className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-semibold">Limits and defaults</legend>
        {AGENT_INSTANCE_DEFAULT_KEYS.map((key) => (
          <div key={key} className="space-y-1">
            <Label htmlFor={`agent-limit-${key}`}>{LIMIT_WORDS[key]}</Label>
            <Input
              id={`agent-limit-${key}`}
              inputMode="numeric"
              value={draft.limits[key]}
              onChange={(event) => update({ limits: { ...draft.limits, [key]: event.target.value } })}
            />
          </div>
        ))}
      </fieldset>
      {saveError !== null && (
        <p role="alert" className="text-sm text-destructive">
          {saveError}
        </p>
      )}
      {saved && <p role="status" className="text-sm text-muted-foreground">Saved.</p>}
      <Button busy={saving} disabledReason={saveReason} onClick={() => void save()}>
        Save the agent settings
      </Button>
    </div>
  );
}

/** Props of one client's row. */
interface ClientRowProperties {
  /** The client as listed. */
  client: AdminAgentClient;
  /**
   * Called with the client as changed.
   *
   * @param changed - The client after the change.
   */
  onChanged: (changed: AdminAgentClient) => void;
  /** Called once it is removed. */
  onRemoved: () => void;
}

/**
 * One registered client with approve, suspend and remove. Remove names the grants it revokes as
 * listed, and the server refuses it when the client or its grant count changed since.
 *
 * @param props - The client and what to do after a change.
 * @returns A list item with its remove confirmation.
 */
function ClientRow({ client, onChanged, onRemoved }: ClientRowProperties) {
  const [busy, setBusy] = useState<"approve" | "suspend" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const grantCount = client.grantCount ?? 0;

  async function change(action: "approve" | "suspend") {
    setBusy(action);
    setError(null);
    try {
      const { client: changed } = await agentPolicyApi.changeClient(client.id, action);
      onChanged({ ...changed, grantCount: client.grantCount });
    } catch (error_) {
      setError(failureMessage(error_, `${action} it`));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy("remove");
    setError(null);
    try {
      await agentPolicyApi.removeClient({ id: client.id, updatedAt: client.updatedAt, grantCount });
      setConfirming(false);
      onRemoved();
    } catch (error_) {
      setError(failureMessage(error_, "remove it; reload the list and check it again"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className="space-y-2 rounded-md border p-3 text-sm" aria-label={client.name}>
      <div className="flex flex-wrap items-center gap-2">
        <Bot aria-hidden="true" className="h-4 w-4" />
        <span className="font-medium">{client.name}</span>
        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{client.clientId}</code>
        <Badge variant={client.state === "APPROVED" ? "default" : "secondary"}>{STATE_WORDS[client.state] ?? client.state}</Badge>
        <span className="text-muted-foreground">
          {grantCount} {grantCount === 1 ? "grant" : "grants"}
        </span>
      </div>
      {error !== null && !confirming && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {client.state !== "APPROVED" && (
          <Button size="compact" variant="outline" busy={busy === "approve"} onClick={() => void change("approve")}>
            Approve
          </Button>
        )}
        {client.state === "APPROVED" && (
          <Button size="compact" variant="outline" busy={busy === "suspend"} onClick={() => void change("suspend")}>
            Suspend
          </Button>
        )}
        <Button size="compact" variant="destructive" opens="dialog" onClick={() => setConfirming(true)}>
          Remove
        </Button>
      </div>
      <ConfirmationDialog
        open={confirming}
        onOpenChange={setConfirming}
        icon={Trash2}
        title={`Remove ${client.name}?`}
        description={`Removes ${client.name} (${client.clientId}) and revokes its ${grantCount} ${grantCount === 1 ? "grant" : "grants"}, as listed.`}
        tone="destructive"
        risk={`${grantCount === 1 ? "Its grant is" : `Its ${grantCount} grants are`} revoked at once; the agent must register again to return.`}
        confirmLabel="Remove"
        loading={busy === "remove"}
        error={error}
        onConfirm={remove}
      />
    </li>
  );
}

/**
 * The registered clients: searchable and paged, each with approve, suspend and remove.
 *
 * @returns The list with its search and paging.
 */
function ClientList() {
  const [query, setQuery] = useState("");
  const [clients, setClients] = useState<AdminAgentClient[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (cursor: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const page = await agentPolicyApi.clients(query, cursor);
        setClients((current) => (cursor === null ? page.items : [...current, ...page.items]));
        setNextCursor(page.nextCursor);
      } catch (error_) {
        setError(failureMessage(error_, "load the agents"));
      } finally {
        setLoading(false);
      }
    },
    [query],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <div className="space-y-3">
      <Input aria-label="Search agents" placeholder="Search agents" value={query} onChange={(event) => setQuery(event.target.value)} />
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <ul className="space-y-2" aria-label="Registered agents">
        {clients.map((client) => (
          <ClientRow
            key={client.id}
            client={client}
            onChanged={(changed) => setClients((current) => current.map((item) => (item.id === changed.id ? changed : item)))}
            onRemoved={() => void load(null)}
          />
        ))}
      </ul>
      {loading && <p className="text-sm text-muted-foreground">Loading the agents…</p>}
      {!loading && clients.length === 0 && error === null && (
        <p className="text-sm text-muted-foreground">{query === "" ? "No agent is registered." : "No agent matches."}</p>
      )}
      {nextCursor !== null && (
        <Button size="compact" variant="outline" busy={loading} onClick={() => void load(nextCursor)}>
          Show more agents
        </Button>
      )}
    </div>
  );
}

/**
 * The instance administration's AI agents section: the instance setting, client self-registration,
 * the default limits, and the registered agents with approve, suspend and remove.
 *
 * @returns The settings card and the agents card.
 */
export function InstanceAgentsAdmin() {
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Agent settings</CardTitle>
          <CardDescription>Whether AI agents work on this instance at all, and the limits every project starts from.</CardDescription>
        </CardHeader>
        <CardContent>
          <InstanceSettings />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Registered agents</CardTitle>
          <CardDescription>Agents people may connect once approved. Removing one revokes every grant it holds.</CardDescription>
        </CardHeader>
        <CardContent>
          <ClientList />
        </CardContent>
      </Card>
    </div>
  );
}
