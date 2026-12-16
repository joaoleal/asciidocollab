'use client';

/**
 * The provider radio group and the per-provider account-username and server URL fields shared by the
 * git connect, initialize and import dialogs. All read the provider descriptors, so a provider's name, mark and
 * username prompt are defined once (`@/lib/git/git-provider-descriptors`).
 */
import { GIT_PROVIDERS } from '@asciidocollab/shared';
import type { GitProvider } from '@asciidocollab/shared';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { GIT_PROVIDER_DESCRIPTORS } from '@/lib/git/git-provider-descriptors';
import { ProviderIcon } from './provider-icon';

/** Props for {@link GitProviderPicker}. */
export interface GitProviderPickerProperties {
  /** The selected provider. */
  value: GitProvider;
  /**
   * Called when the user picks a provider.
   *
   * @param provider - The picked provider.
   */
  onChange: (provider: GitProvider) => void;
  /** Locks the choice while a request is in flight. */
  disabled: boolean;
}

/**
 * One radio per provider, each with its brand mark and name ("Bitbucket Cloud", "Bitbucket Data
 * Center", …), labelled as a single "Git hosting provider" group.
 */
export function GitProviderPicker({ value, onChange, disabled }: GitProviderPickerProperties) {
  return (
    <div className="space-y-2">
      <span className="text-sm font-medium">Provider</span>
      <div
        role="radiogroup"
        aria-label="Git hosting provider"
        className="grid grid-cols-2 gap-1 rounded-md border border-input bg-secondary/40 p-1"
      >
        {GIT_PROVIDERS.map((candidate) => (
          <button
            key={candidate}
            type="button"
            role="radio"
            aria-checked={value === candidate}
            disabled={disabled}
            onClick={() => onChange(candidate)}
            className={`flex items-center justify-center gap-1.5 rounded-sm px-3 py-1.5 text-sm font-medium transition-colors ${
              value === candidate ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <ProviderIcon provider={candidate} />
            {GIT_PROVIDER_DESCRIPTORS[candidate].label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Props for {@link AccountUsernameField}. */
export interface AccountUsernameFieldProperties {
  /** The input's element id, unique within the page. */
  id: string;
  /** The selected provider; the field renders only for one that takes an account username. */
  provider: GitProvider;
  /** The field's current text. */
  value: string;
  /**
   * Called on every edit.
   *
   * @param value - The field's new text.
   */
  onChange: (value: string) => void;
  /** Called when the field loses focus, so the form can check the credential straight away. */
  onBlur?: () => void;
  /** Locks the field while a request is in flight. */
  disabled: boolean;
}

/**
 * The optional account username a provider's token may need — today only a Bitbucket Data Center
 * personal HTTP access token, which authenticates as its owner. Renders nothing for any other
 * provider, so the form asks for a username only where git needs one.
 */
export function AccountUsernameField({ id, provider, value, onChange, onBlur, disabled }: AccountUsernameFieldProperties) {
  const field = GIT_PROVIDER_DESCRIPTORS[provider].accountUsername;
  if (field === null) return null;
  const hintId = `${id}-hint`;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{field.label}</Label>
      <Input
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        aria-describedby={hintId}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
      />
      <p id={hintId} className="text-xs text-muted-foreground">
        {field.hint}
      </p>
    </div>
  );
}

/** Props for {@link ServerUrlField}. */
export interface ServerUrlFieldProperties {
  /** The input's element id, unique within the page. */
  id: string;
  /** The selected provider; the field renders only for one that names its own server. */
  provider: GitProvider;
  /** The field's current text. */
  value: string;
  /**
   * Called on every edit.
   *
   * @param value - The field's new text.
   */
  onChange: (value: string) => void;
  /** Called when the field loses focus, so the form can check the credential straight away. */
  onBlur?: () => void;
  /** Locks the field while a request is in flight. */
  disabled: boolean;
}

/**
 * The server base URL a self-hosted provider's connection names — today only Bitbucket Data
 * Center, whose server can be anywhere on the user's network. Renders nothing for any other provider.
 */
export function ServerUrlField({ id, provider, value, onChange, onBlur, disabled }: ServerUrlFieldProperties) {
  const field = GIT_PROVIDER_DESCRIPTORS[provider].serverUrl;
  if (field === null) return null;
  const hintId = `${id}-hint`;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{field.label}</Label>
      <Input
        id={id}
        type="url"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        placeholder={field.placeholder}
        aria-describedby={hintId}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
      />
      <p id={hintId} className="text-xs text-muted-foreground">
        {field.hint}
      </p>
    </div>
  );
}
