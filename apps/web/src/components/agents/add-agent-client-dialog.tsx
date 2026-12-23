"use client";

import { useState } from "react";
import { Plug } from "lucide-react";
import { AppDialog } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { agentFailureMessage } from "@/components/agents/agent-failure-message";
import { CopyableText } from "@/components/agents/copyable-text";
import { agentPolicyApi, type AddedAgentClient } from "@/lib/api/agent-policy";

/** Props of the dialog that adds a program by hand. */
interface AddAgentClientDialogProperties {
  /** Closes it. */
  onClose: () => void;
  /** Called once the program is stored, while the dialog still shows its credentials. */
  onAdded: () => void;
}

/**
 * Adds a program that cannot identify itself: its name, where it may receive access, and whether it can keep a
 * secret. The dialog then stays open with the client ID and the secret, which the server shows only once.
 */
export function AddAgentClientDialog({ onClose, onAdded }: AddAgentClientDialogProperties) {
  const [name, setName] = useState("");
  const [addresses, setAddresses] = useState("");
  const [confidential, setConfidential] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<AddedAgentClient | null>(null);

  if (added !== null) {
    return (
      <AppDialog
        open
        onOpenChange={onClose}
        icon={Plug}
        size="md"
        title={`${added.client.name} is added`}
        description="Put these in the program's settings, then approve it in the list."
        footer={<Button onClick={onClose}>Done</Button>}
      >
        <div className="space-y-4 text-sm">
          <CopyableText what="client ID" text={added.client.clientId} />
          {added.clientSecret !== null && (
            <>
              <p>This is the only time the secret is shown.</p>
              <CopyableText what="client secret" text={added.clientSecret} />
            </>
          )}
        </div>
      </AppDialog>
    );
  }

  const redirectUris = addresses
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  let addReason: string | null = null;
  if (name.trim() === "") addReason = "Enter a name first";
  else if (redirectUris.length === 0) addReason = "Enter a return address first";

  async function add(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (addReason !== null || saving) return;
    setSaving(true);
    setError(null);
    try {
      setAdded(await agentPolicyApi.addClient({ name: name.trim(), redirectUris, confidential }));
      onAdded();
    } catch (error_) {
      setError(agentFailureMessage(error_, "add it"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppDialog
      open
      onOpenChange={onClose}
      onSubmit={add}
      icon={Plug}
      size="md"
      title="Add a program"
      description="For a program that has no ID page of its own. People can connect it once you approve it."
      error={error}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabledReason={saving && "Wait until it is done"}>
            Cancel
          </Button>
          <Button type="submit" busy={saving} disabledReason={addReason}>
            Add
          </Button>
        </>
      }
    >
      <div className="space-y-1">
        <Label htmlFor="agent-client-name">Name</Label>
        <Input id="agent-client-name" value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="agent-client-addresses">Return addresses (one per line)</Label>
        <textarea
          id="agent-client-addresses"
          aria-describedby="agent-client-addresses-help"
          value={addresses}
          onChange={(event) => setAddresses(event.target.value)}
          rows={3}
          className="w-full rounded-md border bg-background p-2 font-mono text-sm"
        />
        <p id="agent-client-addresses-help" className="text-xs text-muted-foreground">
          Where the program receives access after someone allows it. The program&apos;s documentation gives them: https addresses, or
          http://localhost and http://127.0.0.1 for a program on the person&apos;s computer.
        </p>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4 rounded border-input"
          checked={confidential}
          onChange={(event) => setConfidential(event.target.checked)}
        />
        <span>
          <span className="font-medium">It can keep a secret</span>
          <span className="block text-muted-foreground">Only for a program that runs on a server. One on a person&apos;s computer cannot.</span>
        </span>
      </label>
    </AppDialog>
  );
}
