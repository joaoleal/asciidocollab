"use client";

import { useEffect, useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { InstanceAgentSettingsDto, UpdateInstanceAgentSettingsInput } from "@asciidocollab/shared";
import { AGENT_INSTANCE_DEFAULT_KEYS, type AgentInstanceDefaultKey, type AgentInstanceMode } from "@asciidocollab/primitives";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Pressable } from "@/components/ui/pressable";
import { Select } from "@/components/ui/select";
import { AgentClientsAdmin } from "@/components/agents/agent-clients-admin";
import { agentFailureMessage } from "@/components/agents/agent-failure-message";
import { agentPolicyApi } from "@/lib/api/agent-policy";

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
  const [showLimits, setShowLimits] = useState(false);
  const limitsId = useId();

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
        if (current) setLoadError(agentFailureMessage(error, "load the agent settings"));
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
      setSaveError(agentFailureMessage(error, "save the agent settings"));
    } finally {
      setSaving(false);
    }
  }

  const modeExplanation = MODE_OPTIONS.find((option) => option.value === draft.mode)?.description ?? "";

  return (
    <div className="space-y-4">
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
          <span className="block text-muted-foreground">Most programs do not need this: they identify themselves, or come with this server. While it is on, any program that reaches
            this server can add itself to the list below. Its name is not verified, and nobody can connect it until you approve it.</span>
        </span>
      </label>
      <section className="rounded-md border">
        <Pressable
          aria-expanded={showLimits}
          aria-controls={limitsId}
          onClick={() => setShowLimits((shown) => !shown)}
          className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent"
        >
          <ChevronRight aria-hidden="true" className={showLimits ? "h-4 w-4 rotate-90" : "h-4 w-4"} />
          <span className="font-semibold">Limits and defaults</span>
          <span className="text-muted-foreground">{AGENT_INSTANCE_DEFAULT_KEYS.length} settings</span>
        </Pressable>
        <div id={limitsId} role="group" aria-label="Limits and defaults" hidden={!showLimits} className="border-t p-3">
          <div className="grid items-end gap-3 sm:grid-cols-2">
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
          </div>
        </div>
      </section>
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

/**
 * The instance administration's AI agents section: the instance setting, client self-registration,
 * the default limits, and the programs people may connect.
 *
 * @returns The settings card and the programs card.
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
      <AgentClientsAdmin />
    </div>
  );
}
