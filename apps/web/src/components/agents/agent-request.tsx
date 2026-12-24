"use client";

import { useEffect, useState } from "react";
import { Bot } from "lucide-react";
import type { AgentRequestDto, AgentRequestStatus } from "@asciidocollab/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { agentFailureMessage } from "@/components/agents/agent-failure-message";
import { agentsApi } from "@/lib/api/agents";

/** What the page says for each standing of a program. */
const STATUS_WORDS: Readonly<Record<AgentRequestStatus, { title: string; text: string }>> = {
  unknown: {
    title: "This program is not allowed yet",
    text: "An administrator of this server must allow it before anyone can connect it. If you ask, administrators see this address and your name. The program gets no access until one of them allows it and you choose what it may do.",
  },
  waiting: {
    title: "Waiting for an administrator",
    text: "An administrator has not decided about this program yet. Start the connection again from the program once it is approved.",
  },
  suspended: {
    title: "This program is suspended",
    text: "An administrator has suspended it on this server, so nobody can connect it now. Talk to an administrator if you need it.",
  },
  removed: {
    title: "This program was removed",
    text: "An administrator has removed it from this server, so nobody can connect it. Talk to an administrator if you need it.",
  },
  approved: {
    title: "This program is allowed",
    text: "Start the connection again from the program. You then choose what it may do.",
  },
};

/** What the page says once the person's own request is stored. */
const ASKED_TEXT = "Your request is waiting for an administrator. Start the connection again from the program once it is approved.";

/** Props of the page's card. */
interface AgentRequestProperties {
  /** What the program sent as its `client_id`. */
  clientId: string;
}

/**
 * A program that cannot connect yet: its address, where it stands, and for one nobody asked for, the button that
 * asks an administrator. Nothing is asked by opening the page.
 */
export function AgentRequest({ clientId }: AgentRequestProperties) {
  const [program, setProgram] = useState<AgentRequestDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [asked, setAsked] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    agentsApi
      .programRequest(clientId)
      .then((loaded) => {
        if (current) setProgram(loaded);
      })
      .catch((error: unknown) => {
        if (current) setLoadError(agentFailureMessage(error, "look up this program"));
      });
    return () => {
      current = false;
    };
  }, [clientId]);

  async function ask() {
    setAsking(true);
    setAskError(null);
    try {
      setProgram(await agentsApi.requestProgram(clientId));
      setAsked(true);
    } catch (error) {
      setAskError(agentFailureMessage(error, "ask an administrator"));
    } finally {
      setAsking(false);
    }
  }

  if (loadError !== null) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {loadError}
      </p>
    );
  }
  if (program === null) return <p className="text-sm text-muted-foreground">Looking up the program…</p>;

  const words = STATUS_WORDS[program.status];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-start gap-2 leading-tight">
          <Bot aria-hidden="true" className="mt-1 h-5 w-5 shrink-0" />
          <span className="min-w-0 break-words">{words.title}</span>
        </CardTitle>
        {program.name !== null && <CardDescription>{program.name}</CardDescription>}
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div>
          <p className="font-medium">The program that wants to connect</p>
          <p className="break-all font-mono text-xs leading-5">{program.clientId}</p>
        </div>
        <p role="status">{asked && program.status === "waiting" ? ASKED_TEXT : words.text}</p>
        {askError !== null && (
          <p role="alert" className="text-destructive">
            {askError}
          </p>
        )}
        {program.status === "unknown" && (
          <>
            <p>Ask only if you started this connection yourself.</p>
            <Button busy={asking} onClick={() => void ask()}>
              Ask an administrator
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
