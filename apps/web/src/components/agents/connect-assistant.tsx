"use client";

import { useEffect, useState } from "react";
import type { ConnectableAgentClientDto, ConnectAgentDto } from "@asciidocollab/shared";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Pressable } from "@/components/ui/pressable";
import { agentFailureMessage } from "@/components/agents/agent-failure-message";
import { CopyableText } from "@/components/agents/copyable-text";
import { CONNECT_GUIDES, commandText, isThisComputerOnly, settingsText, type ConnectGuide } from "@/lib/agents/connect-guides";
import { agentsApi } from "@/lib/api/agents";
import { cn } from "@/lib/utilities";

/** The choice for a program that is not in the list. */
const ANOTHER = "another";

/**
 * Leaves out a program's second way in while its first is approved, since that guide already shows it.
 *
 * @param clients - Every approved program.
 * @returns The programs to list.
 */
function listedClients(clients: readonly ConnectableAgentClientDto[]): ConnectableAgentClientDto[] {
  const shownInside = new Set(clients.map((client) => CONNECT_GUIDES[client.clientId]?.fallbackClientId));
  return clients.filter((client) => !shownInside.has(client.clientId));
}

/** Props of a guide's numbered steps. */
interface GuideStepsProperties {
  /** The program's guide. */
  guide: ConnectGuide;
  /** The address the settings point at. */
  serverUrl: string;
}

/** A guide's steps, each with the exact text to copy. */
function GuideSteps({ guide, serverUrl }: GuideStepsProperties) {
  return (
    <ol className="list-decimal space-y-4 pl-5 text-sm">
      {guide.steps.map((step) => (
        <li key={step.text} className="space-y-2">
          <p>{step.text}</p>
          {"command" in step && <CopyableText what="command" text={commandText(step.command, serverUrl)} />}
          {"file" in step && (
            <>
              <CopyableText what="file name" text={step.file} />
              <CopyableText what="settings" text={settingsText(step.settings, serverUrl)} />
              <p className="text-muted-foreground">If the file already exists, keep what is in it and add only the asciidocollab entry.</p>
            </>
          )}
        </li>
      ))}
    </ol>
  );
}

/** Props of the settings for a program without a guide. */
interface BareAddressProperties {
  /** The address to give the program. */
  serverUrl: string;
  /** The approved program, or null for one that is not in the list. */
  client: ConnectableAgentClientDto | null;
}

/** What any program needs: the address alone, and the client ID of one that cannot identify itself. */
function BareAddress({ serverUrl, client }: BareAddressProperties) {
  return (
    <div className="space-y-4 text-sm">
      <p>Add a remote MCP server to the program and give it this address. It then opens your browser to sign in.</p>
      <CopyableText what="address" text={serverUrl} />
      {client?.identity === "claimed" && (
        <>
          <p>If it asks for a client ID, use this one:</p>
          <CopyableText what="client ID" text={client.clientId} />
        </>
      )}
      {client === null && (
        <p className="text-muted-foreground">An administrator must approve a program that is not in the list before you can connect it.</p>
      )}
    </div>
  );
}

/** Props of the chosen program's instructions. */
interface InstructionsProperties {
  /** What the page loaded. */
  connect: ConnectAgentDto;
  /** The chosen program, or null for one that is not in the list. */
  client: ConnectableAgentClientDto | null;
}

/** How to connect the chosen program. */
function Instructions({ connect, client }: InstructionsProperties) {
  const { serverUrl, clients } = connect;
  const guide = client === null ? undefined : CONNECT_GUIDES[client.clientId];
  const fallbackId = guide?.fallbackClientId;
  const fallback = fallbackId !== undefined && clients.some((other) => other.clientId === fallbackId) ? CONNECT_GUIDES[fallbackId] : undefined;
  return (
    <section aria-label="Instructions" className="min-w-0 flex-1 space-y-4">
      <h4 className="font-semibold">{client?.name ?? "Another assistant"}</h4>
      {guide === undefined ? <BareAddress serverUrl={serverUrl} client={client} /> : <GuideSteps guide={guide} serverUrl={serverUrl} />}
      {fallback !== undefined && (
        <div className="space-y-3 border-t pt-4">
          <p className="text-sm font-medium">If signing in does not work, remove that entry and do this instead:</p>
          <GuideSteps guide={fallback} serverUrl={serverUrl} />
        </div>
      )}
      {isThisComputerOnly(serverUrl) && (
        <p className="text-sm text-muted-foreground">
          This address works only for a program on the computer this server runs on. Elsewhere, the program cannot reach it.
        </p>
      )}
    </section>
  );
}

/** Props of one entry of the program list. */
interface ProgramChoiceProperties {
  /** Name shown. */
  name: string;
  /** A second line that tells programs apart, or null. */
  detail: string | null;
  /** Whether its instructions are shown. */
  chosen: boolean;
  /** Shows its instructions. */
  onChoose: () => void;
}

/** One program to pick. */
function ProgramChoice({ name, detail, chosen, onChoose }: ProgramChoiceProperties) {
  return (
    <li>
      <Pressable
        aria-pressed={chosen}
        onClick={onChoose}
        className={cn("w-full rounded-md border px-3 py-2 text-sm hover:bg-accent", chosen && "border-primary bg-accent font-medium")}
      >
        <span className="block">{name}</span>
        {detail !== null && <span className="block break-all text-xs font-normal text-muted-foreground">{detail}</span>}
      </Pressable>
    </li>
  );
}

/** Props of the list with its instructions. */
interface ProgramPickerProperties {
  /** What the page loaded. */
  connect: ConnectAgentDto;
}

/** The searchable list of approved programs beside the instructions of the chosen one. */
function ProgramPicker({ connect }: ProgramPickerProperties) {
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const programs = listedClients(connect.clients);
  const wanted = query.trim().toLowerCase();
  const matches = programs.filter((client) => client.name.toLowerCase().includes(wanted));
  const chosenClient = programs.find((client) => client.clientId === chosen) ?? null;

  return (
    <div className="flex flex-col gap-6 sm:flex-row">
      <div className="space-y-3 sm:w-64 sm:shrink-0">
        {programs.length > 0 && (
          <Input aria-label="Search programs" placeholder="Search programs" value={query} onChange={(event) => setQuery(event.target.value)} />
        )}
        {programs.length === 0 && (
          <p className="text-sm text-muted-foreground">No program is approved yet. An administrator can approve one.</p>
        )}
        {programs.length > 0 && matches.length === 0 && <p className="text-sm text-muted-foreground">No program matches.</p>}
        <ul className="space-y-1" aria-label="Programs">
          {matches.map((client) => (
            <ProgramChoice
              key={client.clientId}
              name={client.name}
              detail={CONNECT_GUIDES[client.clientId] === undefined ? client.clientId : null}
              chosen={chosen === client.clientId}
              onChoose={() => setChosen(client.clientId)}
            />
          ))}
          <ProgramChoice name="Another assistant" detail={null} chosen={chosen === ANOTHER} onChoose={() => setChosen(ANOTHER)} />
        </ul>
      </div>
      {chosen === null ? (
        <p className="text-sm text-muted-foreground">Choose the program you use to see how to connect it.</p>
      ) : (
        <Instructions key={chosen} connect={connect} client={chosenClient} />
      )}
    </div>
  );
}

/**
 * How to connect an assistant: the approved programs, and for the chosen one the exact settings with this server's
 * address filled in. Any other program gets the address alone. It says so when agents are off.
 */
export function ConnectAssistant() {
  const [connect, setConnect] = useState<ConnectAgentDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    agentsApi
      .connectOptions()
      .then((loaded) => {
        if (current) setConnect(loaded);
      })
      .catch((error_: unknown) => {
        if (current) setError(agentFailureMessage(error_, "load the programs"));
      });
    return () => {
      current = false;
    };
  }, []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Choose your program</CardTitle>
        <CardDescription>It signs in through your browser, where you choose what it may do.</CardDescription>
      </CardHeader>
      <CardContent>
        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {error === null && connect === null && <p className="text-sm text-muted-foreground">Loading the programs…</p>}
        {connect !== null && !connect.enabled && (
          <p className="text-sm">AI agents are turned off on this server. An administrator can turn them on.</p>
        )}
        {connect?.enabled === true && <ProgramPicker connect={connect} />}
      </CardContent>
    </Card>
  );
}
