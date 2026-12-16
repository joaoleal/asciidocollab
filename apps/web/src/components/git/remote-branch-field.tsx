'use client';

import { Loader2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { RemoteBranchLookup } from '@/hooks/use-remote-branch-lookup';
import { BranchCombobox } from './branch-combobox';
import { describeRemoteLookupFailure } from './repository-error-messages';

/** Props for {@link RemoteBranchField}. */
export interface RemoteBranchFieldProperties {
  /** The input's id, so the label names it. */
  id: string;
  /**
   * `existing` picks one of the remote's branches (connect, import); `new` names the branch an
   * initialize will create, so any name is accepted and existing branches are only suggested.
   */
  purpose: 'existing' | 'new';
  /** The branch lookup for the URL and token currently in the form. */
  lookup: RemoteBranchLookup;
  /** The chosen or typed branch. */
  value: string;
  /**
   * Called with the newly chosen or typed branch.
   *
   * @param value - The branch now in the field.
   */
  onChange: (value: string) => void;
  /** The remote URL as typed, so an egress refusal can name its host. */
  remoteUrl: string;
  /** Disables the field while a request is in flight. */
  disabled: boolean;
}

/**
 * The connect/import/initialize forms' branch field plus the branch lookup's feedback. Once the
 * remote's branches are known it becomes a searchable select pre-set to the default branch (or, for
 * an initialize, free text with the existing branches suggested); until then — and whenever the
 * lookup could not run — it stays a free-text field so the form can always be submitted. The
 * lookup's outcome is announced politely under the field: a wrong token or a missing repository
 * shows up here before anything is submitted.
 *
 * @param properties - The field's id, purpose, lookup, value and handlers.
 * @returns The labelled branch field and its lookup status line.
 */
export function RemoteBranchField({ id, purpose, lookup, value, onChange, remoteUrl, disabled }: RemoteBranchFieldProperties) {
  const statusId = `${id}-lookup-status`;
  const listing = lookup.status === 'loaded' ? lookup : null;
  const canSelect = listing !== null && listing.branches.length > 0;

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{purpose === 'existing' && canSelect ? 'Branch' : 'Branch (optional)'}</Label>
      {canSelect ? (
        <BranchCombobox
          id={id}
          value={value}
          onChange={onChange}
          options={listing.branches}
          defaultOption={listing.defaultBranch}
          allowCustom={purpose === 'new'}
          disabled={disabled}
          placeholder={purpose === 'new' ? 'Defaults to "main"' : 'Search branches'}
          describedBy={statusId}
        />
      ) : (
        <Input
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={purpose === 'existing' ? "Defaults to the remote's default branch" : 'Defaults to "main"'}
          autoComplete="off"
          disabled={disabled}
          aria-describedby={statusId}
        />
      )}
      <p id={statusId} aria-live="polite" className="min-h-4 text-xs">
        <LookupStatus purpose={purpose} lookup={lookup} remoteUrl={remoteUrl} />
      </p>
    </div>
  );
}

/** The one-line status under the branch field for the current lookup state. */
function LookupStatus({
  purpose,
  lookup,
  remoteUrl,
}: {
  purpose: 'existing' | 'new';
  lookup: RemoteBranchLookup;
  remoteUrl: string;
}) {
  switch (lookup.status) {
    case 'idle': {
      return <span className="text-muted-foreground">Enter the remote URL and token to load its branches.</span>;
    }
    case 'loading': {
      return (
        <span className="flex items-center gap-1 text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
          Checking the token and loading branches…
        </span>
      );
    }
    case 'failed': {
      return <span className="text-destructive">{describeRemoteLookupFailure(lookup.error, remoteUrl)}</span>;
    }
    case 'loaded': {
      if (lookup.branches.length === 0) {
        return purpose === 'new' ? (
          <span className="text-muted-foreground">Token accepted. The repository is empty, ready to initialize.</span>
        ) : (
          <span className="text-muted-foreground">
            Token accepted. The repository is empty — it has no branches yet.
          </span>
        );
      }
      return purpose === 'new' ? (
        <span className="text-destructive">
          This repository already has branches. Initialize needs an empty repository — connect to it instead.
        </span>
      ) : (
        <span className="text-muted-foreground">
          Token accepted. {lookup.branches.length === 1 ? '1 branch' : `${lookup.branches.length} branches`} found.
        </span>
      );
    }
  }
}
