'use client';

/**
 * The provider select and the per-provider token-type choice shared by the git connect, initialize
 * and import dialogs (the token-type choice by the rotate dialog too). Both read the provider
 * descriptors, so a provider's name, mark and token kinds are defined once
 * (`@/lib/git/git-provider-descriptors`).
 */
import { GIT_PROVIDERS } from '@asciidocollab/shared';
import type { GitProvider, GitProviderAvailabilityReason } from '@asciidocollab/shared';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import type { GitProviderAvailabilityMap } from '@/hooks/use-git-provider-selection';
import { GIT_PROVIDER_DESCRIPTORS } from '@/lib/git/git-provider-descriptors';
import { ProviderIcon } from './provider-icon';

/** What the picker says about a provider this server limits: on the option when unavailable, under the select when restricted. */
const AVAILABILITY_WORDING: Readonly<Record<GitProviderAvailabilityReason, string>> = {
  datacenter_servers_disabled: 'turned off on this server',
  datacenter_approved_servers_only:
    'This server reaches only the Bitbucket Data Center servers an administrator has approved.',
};

/**
 * Said under the provider select while a self-hosted server's URL leaves the provider to the user:
 * the address of a GitLab and of a GitHub Enterprise Server look alike.
 */
export const SELF_HOSTED_CHOICE_NOTE = 'A self-hosted server is not recognized from its URL: choose which provider runs it.';

/**
 * Said in every dialog that connects a repository, before the token is sent: connecting writes to
 * the repository's settings, not only to its branches, and a user should know that before granting
 * the token the webhook permission.
 */
export const WEBHOOK_NOTICE =
  'Where this server receives live updates, connecting registers a webhook on the repository so its changes arrive at once. The webhook is removed when the project is disconnected.';

/**
 * The webhook notice as a muted line of a connect, initialize or import form.
 *
 * @returns The paragraph.
 */
export function WebhookNotice() {
  return <p className="text-xs text-muted-foreground">{WEBHOOK_NOTICE}</p>;
}

/** Props for {@link GitProviderPicker}. */
export interface GitProviderPickerProperties {
  /** The select's element id, unique within the page. */
  id: string;
  /** The selected provider, or null while the user still has to pick one. */
  value: GitProvider | null;
  /**
   * Called when the user picks a provider.
   *
   * @param provider - The picked provider.
   */
  onChange: (provider: GitProvider) => void;
  /** Locks the choice while a request is in flight. */
  disabled: boolean;
  /** Which providers this server offers; a provider left out is available. */
  availability: GitProviderAvailabilityMap;
}

/**
 * A select of every provider, each with its brand mark, the chosen one's inside the box. A select keeps
 * every name ("Bitbucket Data Center" included) on one line at any dialog width, where a row of
 * buttons had to wrap or truncate. A provider this server has turned off stays listed — so its
 * absence is explained, not puzzling — but disabled, with the reason in its text, so no details can
 * be typed for a connection that cannot work. A provider the server only partly allows carries a
 * note once chosen.
 */
export function GitProviderPicker({ id, value, onChange, disabled, availability }: GitProviderPickerProperties) {
  const entry = value === null ? undefined : availability[value];
  const restriction = entry?.available === true ? entry.reason ?? null : null;
  const noteId = `${id}-note`;
  const choiceNoteId = `${id}-choice`;
  let describedBy: string | undefined;
  if (value === null) describedBy = choiceNoteId;
  else if (restriction !== null) describedBy = noteId;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Provider</Label>
      <Select
        id={id}
        value={value ?? ''}
        placeholder="Choose the provider"
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={(picked) => {
          if (picked !== '') onChange(picked);
        }}
        options={GIT_PROVIDERS.map((candidate) => {
          const entry = availability[candidate];
          return {
            value: candidate,
            label: GIT_PROVIDER_DESCRIPTORS[candidate].label,
            icon: <ProviderIcon provider={candidate} />,
            unavailable: entry?.available === false ? AVAILABILITY_WORDING[entry.reason ?? 'datacenter_servers_disabled'] : null,
          };
        })}
      />
      {value === null && (
        <p id={choiceNoteId} className="text-xs text-muted-foreground">
          {SELF_HOSTED_CHOICE_NOTE}
        </p>
      )}
      {restriction !== null && (
        <p id={noteId} className="text-xs text-muted-foreground">
          {AVAILABILITY_WORDING[restriction]}
        </p>
      )}
    </div>
  );
}

/** Props for {@link TokenTypeField}. */
export interface TokenTypeFieldProperties {
  /** Prefix for the radio group's name and the username input's id, unique within the page. */
  idBase: string;
  /** The selected provider; the field renders only for one whose tokens sign in differently by kind. */
  provider: GitProvider;
  /** The selected token kind. */
  tokenKind: string;
  /**
   * Called when the user picks a token kind.
   *
   * @param tokenKind - The picked kind's value.
   */
  onTokenKindChange: (tokenKind: string) => void;
  /** The username field's current text. */
  accountUsername: string;
  /**
   * Called on every edit of the username.
   *
   * @param value - The field's new text.
   */
  onAccountUsernameChange: (value: string) => void;
  /** Called when the username loses focus, so the form can check the credential straight away. */
  onBlur?: () => void;
  /** Locks the choice and the field while a request is in flight. */
  disabled: boolean;
}

/**
 * "Which token do you hold?" as an explicit radio group — today only for Bitbucket Data Center, whose
 * personal HTTP access token signs in as its owner while a project or repository token signs in as
 * itself. Choosing a personal token reveals the owner's username as a required field; any other kind
 * asks for nothing more. Renders nothing for a provider whose tokens all sign in alike.
 */
export function TokenTypeField({
  idBase,
  provider,
  tokenKind,
  onTokenKindChange,
  accountUsername,
  onAccountUsernameChange,
  onBlur,
  disabled,
}: TokenTypeFieldProperties) {
  const tokenKinds = GIT_PROVIDER_DESCRIPTORS[provider].tokenKinds;
  if (tokenKinds === null) return null;
  const asksAccountUsername = tokenKinds.kinds.find((kind) => kind.value === tokenKind)?.asksAccountUsername ?? false;
  const usernameId = `${idBase}-account-username`;
  return (
    <div className="space-y-3">
      <fieldset className="space-y-2" disabled={disabled}>
        <legend className="text-sm font-medium">{tokenKinds.legend}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {tokenKinds.kinds.map((kind) => (
            <label key={kind.value} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name={`${idBase}-token-kind`}
                value={kind.value}
                checked={tokenKind === kind.value}
                onChange={() => onTokenKindChange(kind.value)}
                disabled={disabled}
              />
              {kind.label}
            </label>
          ))}
        </div>
      </fieldset>
      {asksAccountUsername && (
        <div className="space-y-2">
          <Label htmlFor={usernameId}>{tokenKinds.accountUsernameLabel}</Label>
          <Input
            id={usernameId}
            value={accountUsername}
            onChange={(event) => onAccountUsernameChange(event.target.value)}
            onBlur={onBlur}
            required
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
          />
        </div>
      )}
    </div>
  );
}
