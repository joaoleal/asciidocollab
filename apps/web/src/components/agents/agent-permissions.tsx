"use client";

import { useId } from "react";
import { Check, Minus } from "lucide-react";
import { Label } from "@/components/ui/label";

/** Each scope said in plain words. */
export const SCOPE_WORDS: Readonly<Record<string, string>> = {
  "projects:read": "See which projects it can work in",
  "files:read": "Read files",
  "review:read": "Read comments and suggestions",
  "review:write": "Suggest changes and comment",
  "files:write": "Edit files directly",
  "files:create": "Create and upload files",
  "files:delete": "Delete and move files",
  "git:read": "See git history",
  "git:commit": "Commit, and ask for pushes",
};

/** The scopes that only read, in the order shown. Every other one, a scope this page has no words for included, changes something. */
const READING_SCOPES: readonly string[] = ["projects:read", "files:read", "review:read", "git:read"];
/** The scopes that change something, from the least to the most. */
const CHANGING_SCOPES: readonly string[] = ["review:write", "files:write", "files:create", "files:delete", "git:commit"];

/** Scopes under one heading. */
interface PermissionGroup {
  /** What they have in common. */
  readonly title: string;
  /** The scopes, in the order shown. */
  readonly scopes: readonly string[];
}

/**
 * Splits scopes into what only reads and what changes something, the difference that matters at a glance.
 *
 * @param scopes - The scopes to show.
 * @returns The groups that hold any of them.
 */
function groupsOf(scopes: readonly string[]): PermissionGroup[] {
  const unknown = scopes.filter((scope) => SCOPE_WORDS[scope] === undefined);
  return [
    { title: "Read", scopes: READING_SCOPES.filter((scope) => scopes.includes(scope)) },
    { title: "Change", scopes: [...CHANGING_SCOPES.filter((scope) => scopes.includes(scope)), ...unknown] },
  ].filter((group) => group.scopes.length > 0);
}

/**
 * Says in a few words how far an agent's access goes.
 *
 * @param scopes - What it may do.
 * @returns The words for its strongest permission.
 */
export function accessLevel(scopes: readonly string[]): string {
  const changing = scopes.filter((scope) => !READING_SCOPES.includes(scope));
  if (changing.length === 0) return "Only reads";
  return changing.every((scope) => scope === "review:write") ? "Reads and suggests" : "Makes changes itself";
}

/** Props of the permission overview. */
interface PermissionOverviewProperties {
  /** What the agent may do. */
  scopes: readonly string[];
}

/** Everything an agent could be allowed, with what this one may do ticked and the rest dimmed, so both are seen at once. */
export function PermissionOverview({ scopes }: PermissionOverviewProperties) {
  return (
    <div className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      {groupsOf([...new Set([...Object.keys(SCOPE_WORDS), ...scopes])]).map((group) => (
        <div key={group.title}>
          <p className="mb-1 text-xs font-semibold text-muted-foreground">{group.title}</p>
          <ul className="space-y-0.5" aria-label={`${group.title} permissions`}>
            {group.scopes.map((scope) => {
              const allowed = scopes.includes(scope);
              const Mark = allowed ? Check : Minus;
              return (
                <li key={scope} className={allowed ? "flex items-center gap-2" : "flex items-center gap-2 text-muted-foreground"}>
                  <Mark aria-hidden="true" className={allowed ? "h-4 w-4 shrink-0 text-primary" : "h-4 w-4 shrink-0 opacity-60"} />
                  {!allowed && <span className="sr-only">Not allowed:</span>}
                  <span>{SCOPE_WORDS[scope] ?? scope}</span>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** Props of the permission ticks. */
interface PermissionChoicesProperties {
  /** The scopes that can be ticked. */
  offered: readonly string[];
  /** The ones ticked. */
  chosen: ReadonlySet<string>;
  /**
   * Called when one is ticked or cleared.
   *
   * @param scope - Name of the permission, as sent to the server.
   * @param on - Whether it is ticked now.
   */
  onToggle: (scope: string, on: boolean) => void;
}

/** A tick per permission, in the same two groups as the overview. */
export function PermissionChoices({ offered, chosen, onToggle }: PermissionChoicesProperties) {
  const prefix = useId();
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">What it may do</legend>
      <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {groupsOf(offered).map((group) => (
          <div key={group.title} role="group" aria-label={group.title} className="space-y-2">
            <p aria-hidden="true" className="text-xs font-semibold text-muted-foreground">
              {group.title}
            </p>
            {group.scopes.map((scope) => (
              <div key={scope} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id={`${prefix}-${scope}`}
                  checked={chosen.has(scope)}
                  onChange={(event) => onToggle(scope, event.target.checked)}
                  className="h-4 w-4 shrink-0 rounded border"
                />
                <Label htmlFor={`${prefix}-${scope}`}>{SCOPE_WORDS[scope] ?? scope}</Label>
              </div>
            ))}
          </div>
        ))}
      </div>
    </fieldset>
  );
}
