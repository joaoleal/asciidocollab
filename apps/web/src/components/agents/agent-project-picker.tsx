"use client";

import { useCallback, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { settingsSection } from "@/components/settings/sections";
import { usePagedList } from "@/hooks/use-paged-list";
import { useSettledValue } from "@/hooks/use-settled-value";
import type { ConsentableProject, ConsentableProjectPage } from "@/lib/api/agents";
import { cn } from "@/lib/utilities";

/** Why a project cannot be chosen, in words. */
const UNAVAILABLE_WORDS: Readonly<Record<string, string>> = {
  project_policy: "Agents are off",
  client_not_allowed: "Allows only other agents",
};

/** The project settings section that turns agents on, by the name its navigation shows. */
const AGENTS_SECTION_NAME = settingsSection("agents").label;

/** Which projects the list shows: those that can be chosen, all of them, or those chosen so far. */
type ProjectView = "allowing" | "all" | "selected";

/**
 * Says the project list failed to load.
 *
 * @param error - What the request threw.
 * @returns The sentence shown above the list.
 */
function describeProjectsFailure(error: unknown): string {
  return error instanceof Error && error.message !== "" ? `Could not load your projects: ${error.message}` : "Could not load your projects.";
}

/** A project as it is chosen: one the agent has already is known by its name alone. */
type PickedProject = Pick<ConsentableProject, "id" | "name"> & Partial<ConsentableProject>;

/**
 * Says the person's role in a project and what the project lets agents do.
 *
 * @param project - The project, with as much as is known of it.
 * @returns The words, or null when only its name is known.
 */
function standing({ role, policyMode, unavailable }: PickedProject): string | null {
  if (role === undefined || policyMode === undefined) return null;
  const reason = unavailable ?? null;
  const allows = reason === null ? policyMode.toLowerCase().replaceAll("_", " ") : (UNAVAILABLE_WORDS[reason] ?? reason.replaceAll("_", " "));
  return `${role} · ${allows}`;
}

/** Props of one project's row. */
interface ProjectRowProperties {
  /** The project. */
  project: PickedProject;
  /** Whether it is chosen. */
  checked: boolean;
  /**
   * Called when it is ticked or cleared.
   *
   * @param on - Whether it is now chosen.
   */
  onToggle: (on: boolean) => void;
}

/** One project: its tick and name, with the person's role and what the project lets agents do on the right. */
function ProjectRow({ project, checked, onToggle }: ProjectRowProperties) {
  const closed = (project.unavailable ?? null) !== null;
  // What an agent has can be taken away whatever the project's owner decided since.
  const blocked = closed && !checked;
  return (
    <li className={cn("flex items-start gap-3 px-3 py-2", !blocked && "hover:bg-accent/40")}>
      <input
        type="checkbox"
        id={`project-${project.id}`}
        checked={checked}
        disabled={blocked}
        onChange={(event) => onToggle(event.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 rounded border"
      />
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-4">
        <Label htmlFor={`project-${project.id}`} className="min-w-0 break-words leading-5">
          {project.name}
        </Label>
        <span className="text-sm text-muted-foreground">
          {standing(project)}
          {closed && project.role === "owner" && (
            <>
              {" · "}
              <a
                href={`/dashboard/projects/${encodeURIComponent(project.id)}/settings?section=agents`}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Settings of ${project.name}, opens in a new tab`}
                className="underline underline-offset-2"
              >
                Settings
              </a>
            </>
          )}
        </span>
      </div>
    </li>
  );
}

/** The projects chosen so far, by id, with what their rows show. */
export type ChosenProjects = ReadonlyMap<string, PickedProject>;

/** Props of the project picker. */
interface AgentProjectPickerProperties {
  /**
   * Reads one page of the projects that may be chosen; keep it stable, since a new one starts the list over.
   *
   * @param query - Part of a project name.
   * @param policy - `allowing` for choosable projects only, `all` to also show the others.
   * @param cursor - The next-page cursor, or null for the first page.
   * @returns The page.
   */
  fetchPage: (query: string, policy: "allowing" | "all", cursor: string | null) => Promise<ConsentableProjectPage>;
  /** What the program is called in a sentence. */
  agentWords: string;
  /** The projects chosen. */
  chosen: ChosenProjects;
  /**
   * Called with every project chosen after a change.
   *
   * @param change - Makes the new choice from the old.
   */
  onChange: (change: (current: ChosenProjects) => ChosenProjects) => void;
}

/**
 * The projects an agent may be given: a searched, paged list that scrolls in its own frame, so a hundred
 * projects take the room of a few. A choice outlives the search it was made in, and the chosen ones can be
 * shown by themselves, so nothing is given that the person cannot look over first.
 */
export function AgentProjectPicker({ fetchPage, agentWords, chosen, onChange }: AgentProjectPickerProperties) {
  const [query, setQuery] = useState("");
  const [view, setView] = useState<ProjectView>("allowing");
  const search = useSettledValue(query);
  // The chosen ones are shown from what was chosen; the list behind them stays the choosable one.
  const policy = view === "all" ? "all" : "allowing";
  const fetchProjects = useCallback(
    (cursor: string | null) => fetchPage(search, policy, cursor),
    [fetchPage, search, policy],
  );
  const { items, total, hasMore, loading, error, showMore } = usePagedList<ConsentableProject>(fetchProjects, describeProjectsFailure);

  const needle = query.trim().toLowerCase();
  const chosenShown = useMemo(
    () =>
      [...chosen.values()]
        .filter((project) => project.name.toLowerCase().includes(needle))
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    [chosen, needle],
  );
  const onlyChosen = view === "selected";
  const shown: readonly PickedProject[] = onlyChosen ? chosenShown : items;
  const choosable = shown.filter((project) => (project.unavailable ?? null) === null);
  const noneAllowing = view === "allowing" && needle === "";

  function toggle(project: PickedProject, on: boolean) {
    onChange((current) => {
      const next = new Map(current);
      if (on) next.set(project.id, project);
      else next.delete(project.id);
      return next;
    });
  }

  let count = `${total} ${total === 1 ? "project" : "projects"}`;
  if (onlyChosen) count = `${shown.length} shown`;
  else if (hasMore) count = `${items.length} of ${total} projects shown`;

  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-medium">Projects</legend>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-48 flex-1">
          <Input
            className="h-9"
            aria-label="Search projects"
            placeholder="Search projects"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <SegmentedControl<ProjectView>
          label="Which projects"
          size="form"
          kind="radio"
          value={view}
          onChange={setView}
          options={[
            { value: "allowing", label: "Allowing agents" },
            { value: "all", label: "All" },
            { value: "selected", label: `Selected (${chosen.size})` },
          ]}
        />
      </div>
      {error !== null && !onlyChosen && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="overflow-hidden rounded-md border">
        <div className="flex flex-wrap items-center justify-between gap-x-3 border-b bg-muted/40 px-3 py-1 text-sm text-muted-foreground">
          <span>{count}</span>
          <div className="flex items-center gap-1">
            <Button
              size="toolbar"
              variant="ghost"
              disabledReason={choosable.length === 0 ? "No project here can be chosen" : null}
              onClick={() => onChange((current) => new Map([...current, ...choosable.map((project) => [project.id, project] as const)]))}
            >
              Select all shown
            </Button>
            <Button
              size="toolbar"
              variant="ghost"
              disabledReason={chosen.size === 0 ? "No project is selected" : null}
              onClick={() => onChange(() => new Map())}
            >
              Clear selection
            </Button>
          </div>
        </div>
        <ScrollArea className="max-h-80">
          <ul className="divide-y" aria-label="Your projects">
            {shown.map((project) => (
              <ProjectRow key={project.id} project={project} checked={chosen.has(project.id)} onToggle={(on) => toggle(project, on)} />
            ))}
          </ul>
          {!onlyChosen && loading && <p className="px-3 py-2 text-sm text-muted-foreground">Loading projects…</p>}
          {onlyChosen && shown.length === 0 && (
            <p className="px-3 py-2 text-sm text-muted-foreground">{chosen.size === 0 ? "No project is selected yet." : "No selected project matches."}</p>
          )}
          {!onlyChosen && !loading && items.length === 0 && error === null && (
            noneAllowing ? (
              <div className="space-y-2 p-3 text-sm">
                <p className="font-medium">None of your projects allows {agentWords} yet.</p>
                <p>
                  In a project&apos;s settings, under {AGENTS_SECTION_NAME}, its owner can turn agents on, or add this program if the project
                  allows only some. Show all your projects to see what each one needs.
                </p>
                <Button size="compact" variant="outline" onClick={() => setView("all")}>
                  Show all projects
                </Button>
              </div>
            ) : (
              <p className="px-3 py-2 text-sm text-muted-foreground">No project matches.</p>
            )
          )}
          {!onlyChosen && hasMore && (
            <div className="border-t px-3 py-2">
              <Button size="compact" variant="outline" busy={loading} onClick={showMore}>
                Show more projects
              </Button>
            </div>
          )}
        </ScrollArea>
      </div>
    </fieldset>
  );
}
