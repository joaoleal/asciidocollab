"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, ShieldAlert, TriangleAlert } from "lucide-react";
import type { AgentConsentDto } from "@asciidocollab/shared";
import { PermissionChoices } from "@/components/agents/agent-permissions";
import { AgentProjectPicker, type ChosenProjects } from "@/components/agents/agent-project-picker";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { agentsApi } from "@/lib/api/agents";
import { navigateTo } from "@/lib/navigate";

/** The scopes ticked before the user chooses: reading and suggesting only. */
const PRESELECTED_SCOPES: ReadonlySet<string> = new Set(["projects:read", "files:read", "review:read", "review:write"]);

/** Props of the consent form. */
interface ConsentFormProperties {
  /** The consent request the form decides. */
  requestId: string;
}

/**
 * Turns a failed request into a sentence for the page.
 *
 * @param error - What the request threw.
 * @param what - What was being loaded.
 * @returns A sentence naming what failed to load, with the reason when there is one.
 */
function failureMessage(error: unknown, what: string): string {
  return error instanceof Error && error.message !== "" ? `Could not load ${what}: ${error.message}` : `Could not load ${what}.`;
}

/**
 * Minutes to add to local time to reach UTC at an instant, as `Date.getTimezoneOffset` counts them.
 *
 * @param instant - The instant asked about; daylight saving makes the answer depend on it.
 * @returns The offset in minutes: positive west of UTC.
 */
export type ZoneOffset = (instant: Date) => number;

/** The browser's own time zone. */
const BROWSER_ZONE: ZoneOffset = (instant) => instant.getTimezoneOffset();

const MINUTE_MS = 60_000;

/**
 * The calendar day of an instant where the person is, as the `yyyy-mm-dd` a date field holds.
 *
 * @param iso - The instant, ISO 8601.
 * @param zone - The person's time zone; the browser's by default.
 * @returns The local calendar date.
 */
export function localDay(iso: string, zone: ZoneOffset = BROWSER_ZONE): string {
  const instant = new Date(iso);
  return new Date(instant.getTime() - zone(instant) * MINUTE_MS).toISOString().slice(0, 10);
}

/**
 * The instant a chosen end day stands for: its last second in the person's own time zone, never past the
 * latest expiry allowed. A day read in UTC would end hours early west of UTC, before the person's own
 * today is over.
 *
 * @param day - The chosen `yyyy-mm-dd`.
 * @param latest - The latest expiry the request allows, ISO 8601.
 * @param zone - The person's time zone; the browser's by default.
 * @returns The expiry to send, ISO 8601, or null when `day` is not a calendar date (a cleared field).
 */
export function expiryInstant(day: string, latest: string, zone: ZoneOffset = BROWSER_ZONE): string | null {
  const wallClock = new Date(`${day}T23:59:59.000Z`);
  if (Number.isNaN(wallClock.getTime()) || wallClock.toISOString().slice(0, 10) !== day) return null;
  // The offset is the one in force at the end of that day, which daylight saving can make differ from now.
  const guess = wallClock.getTime() + zone(wallClock) * MINUTE_MS;
  const endOfDay = wallClock.getTime() + zone(new Date(guess)) * MINUTE_MS;
  const capped = Math.min(endOfDay, new Date(latest).getTime());
  return capped === endOfDay ? new Date(endOfDay).toISOString() : latest;
}

/** Props of the part that says who asks. */
interface AgentIdentityProperties {
  /** The program, and where it wants access sent. */
  details: Pick<AgentConsentDto, "agent" | "returnsTo">;
}

/**
 * Who asks and where access goes: the host that proves the maker, or that the name is only the program's own claim,
 * and the website or the program on this computer that receives access.
 */
function AgentIdentity({ details: { agent, returnsTo } }: AgentIdentityProperties) {
  return (
    <dl className="grid gap-3 rounded-md border p-3 text-sm sm:grid-cols-2">
      <div>
        <dt className="font-medium">Who it is</dt>
        {agent.identity === "verified" ? (
          <dd>
            Verified: this program is published by <strong>{agent.idPageHost}</strong>.
          </dd>
        ) : (
          <dd className="mt-1 flex items-start gap-2 rounded-md border p-2 border-[hsl(var(--warning-border))] bg-[hsl(var(--warning-bg))] text-[hsl(var(--warning))]">
            <TriangleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0">
              <strong>Name not verified.</strong> The program calls itself {agent.name}, and this server cannot check that.
            </span>
          </dd>
        )}
      </div>
      <div>
        <dt className="font-medium">Where access is sent</dt>
        <dd>
          {returnsTo.kind === "web" ? (
            <>
              To the website <strong>{returnsTo.address}</strong>. Continue only if you expect that site.
            </>
          ) : (
            <>
              To a program on this computer (<strong>{returnsTo.address}</strong>). Continue only if you started this connection
              yourself.
            </>
          )}
        </dd>
      </div>
    </dl>
  );
}

/**
 * The consent form an agent's request opens: who asks, where access is sent and for which account, each permission in plain
 * words (reading and suggesting pre-selected), a searchable, paged project picker, path narrowing, an
 * expiry, whether other editors may send the agent requests, and a warning that content leaves for the
 * agent's provider. Allow and Deny navigate by script to where the server says.
 */
export function ConsentForm({ requestId }: ConsentFormProperties) {
  const [details, setDetails] = useState<AgentConsentDto | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [scopes, setScopes] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<ChosenProjects>(new Map());
  const [paths, setPaths] = useState("");
  const [expiry, setExpiry] = useState("");
  const [allowEditors, setAllowEditors] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<"allow" | "deny" | null>(null);

  useEffect(() => {
    let cancelled = false;
    agentsApi
      .consentRequest(requestId)
      .then((loaded) => {
        if (cancelled) return;
        setDetails(loaded);
        setScopes(new Set(loaded.scopes.filter((scope) => PRESELECTED_SCOPES.has(scope))));
        setPaths(loaded.paths.join("\n"));
        setExpiry(localDay(loaded.latestExpiry));
      })
      .catch((error: unknown) => {
        if (!cancelled) setDetailsError(failureMessage(error, "this request"));
      });
    return () => {
      cancelled = true;
    };
  }, [requestId]);

  const fetchProjects = useCallback(
    (query: string, policy: "allowing" | "all", cursor: string | null) => agentsApi.consentableProjects(requestId, query, policy, cursor),
    [requestId],
  );

  async function decide(approve: boolean) {
    if (details === null) return;
    setDecisionError(null);
    // A denial grants nothing, so it carries no expiry; an approval needs a real end day.
    let expiresAt: string | undefined;
    if (approve) {
      const instant = expiryInstant(expiry, details.latestExpiry);
      if (instant === null) {
        setDecisionError("Choose when the access ends.");
        return;
      }
      expiresAt = instant;
    }
    setDeciding(approve ? "allow" : "deny");
    try {
      const { redirectTo } = await agentsApi.decide({
        requestId,
        approve,
        scopes: details.scopes.filter((scope) => scopes.has(scope)),
        projects: [...selected.keys()],
        paths: paths
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line !== ""),
        ...(expiresAt === undefined ? {} : { expiresAt }),
        allowRequestsFromEditors: allowEditors,
      });
      navigateTo(redirectTo);
    } catch (error) {
      setDecisionError(error instanceof Error ? error.message : "The decision could not be recorded.");
      setDeciding(null);
    }
  }

  if (detailsError !== null) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {detailsError}
      </p>
    );
  }
  if (details === null) return <p className="text-sm text-muted-foreground">Loading the request…</p>;

  if (details.agent.state !== "APPROVED") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>An administrator must approve this program</CardTitle>
          <CardDescription>
            Nothing was shared with {details.agent.name}. Once an administrator of this server has approved it, connect again from the
            program.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const nameClaimed = details.agent.identity === "claimed";
  let allowReason: string | null = null;
  if (scopes.size === 0) allowReason = "Choose at least one permission";
  else if (selected.size === 0) allowReason = "Choose at least one project";
  else if (expiry === "") allowReason = "Choose when the access ends";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-start gap-2 leading-tight">
          <Bot aria-hidden="true" className="mt-1 h-5 w-5 shrink-0" />
          <span className="min-w-0 break-words">
            {nameClaimed ? `A program calling itself ${details.agent.name}` : details.agent.name} wants to work in your projects
          </span>
        </CardTitle>
        <CardDescription>
          It will act as {details.account.displayName} ({details.account.email}).
        </CardDescription>
      </CardHeader>
      {/* The margin keeps what the keyboard reaches clear of the decision bar at the bottom. */}
      <CardContent className="space-y-4 [&_:is(a,button,input,textarea)]:scroll-mb-24">
        <AgentIdentity details={details} />

        <p className="flex items-start gap-2 rounded-md border px-3 py-2 text-sm border-[hsl(var(--warning-border))] bg-[hsl(var(--warning-bg))] text-[hsl(var(--warning))]">
          <ShieldAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          What the agent reads leaves this server for the agent&apos;s provider.
        </p>

        <PermissionChoices
          offered={details.scopes}
          chosen={scopes}
          onToggle={(scope, on) =>
            setScopes((current) => {
              const next = new Set(current);
              if (on) next.add(scope);
              else next.delete(scope);
              return next;
            })
          }
        />

        <AgentProjectPicker
          fetchPage={fetchProjects}
          agentWords={nameClaimed ? "this program" : details.agent.name}
          chosen={selected}
          onChange={setSelected}
        />

        <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="consent-paths">Only these paths</Label>
            <textarea
              id="consent-paths"
              aria-describedby="consent-paths-help"
              value={paths}
              onChange={(event) => setPaths(event.target.value)}
              rows={2}
              className="w-full rounded-md border bg-background p-2 font-mono text-sm"
            />
            <p id="consent-paths-help" className="text-xs text-muted-foreground">
              One pattern per line, such as docs/**. Empty means whole projects.
            </p>
          </div>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="consent-expiry">Access ends on</Label>
              <Input
                id="consent-expiry"
                type="date"
                value={expiry}
                max={localDay(details.latestExpiry)}
                onChange={(event) => setExpiry(event.target.value)}
              />
            </div>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="consent-editors"
                checked={allowEditors}
                onChange={(event) => setAllowEditors(event.target.checked)}
                className="h-4 w-4 shrink-0 rounded border"
              />
              <Label htmlFor="consent-editors" className="leading-5">Allow requests from other editors of these projects</Label>
            </div>
          </div>
        </div>

        {/* Stays in sight however long the list of projects is. */}
        <div className="sticky bottom-0 -mx-6 -mb-6 space-y-2 rounded-b-lg border-t bg-card px-6 py-3">
          {decisionError !== null && (
            <p role="alert" className="text-sm text-destructive">
              {decisionError}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {allowReason !== null && <p className="mr-auto text-sm text-muted-foreground">To allow it: {allowReason.toLowerCase()}.</p>}
            <Button variant="outline" busy={deciding === "deny"} disabledReason={deciding === "allow" ? "Allowing…" : null} onClick={() => void decide(false)}>
              Deny
            </Button>
            <Button busy={deciding === "allow"} disabledReason={allowReason ?? (deciding === "deny" ? "Denying…" : null)} onClick={() => void decide(true)}>
              Allow
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
