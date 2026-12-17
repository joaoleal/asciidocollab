'use client';

/**
 * Editor-only header affordance: shows the project's current branch, lists every local branch and
 * those only the remote repository has in a dropdown with a switch action on each, and offers a "New branch…" dialog to create one — and, by
 * default, switch to it through the same `onSwitch` flow a picked branch takes. The
 * dropdown reuses `DropdownMenu` (there is no Select/Combobox in this app); the create dialog
 * mirrors the commit dialog's own-form-component pattern so a typed name/error never survives a
 * close/reopen. The switch confirm step (for the two synchronous `checkoutBranch` refusals) is a
 * separate `BranchSwitchDialog`, mounted independently — see `useBranches`.
 */
import { useEffect, useRef, useState } from 'react';
import { Check, GitBranch, GitBranchPlus, Plus } from 'lucide-react';
import { AppDialog } from '@/components/ui/app-dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ApiError } from '@/lib/api/transport';
import type { BranchDto } from '@asciidocollab/shared';

const NAME_FIELD_ID = 'branch-switcher-new-branch-name';
const SWITCH_FIELD_ID = 'branch-switcher-switch-to-new-branch';

/** Said when creating a branch is refused for a reason with no more specific wording of its own. */
const GENERIC_BRANCH_FAILURE = "Couldn't create the branch.";

/**
 * Turns a refused branch creation into the sentence shown on the "New branch…" form, keyed by the
 * backend's typed error code rather than its prose.
 */
export function describeBranchFailure(caught: unknown): string {
  if (!(caught instanceof ApiError)) return GENERIC_BRANCH_FAILURE;
  switch (caught.code) {
    case 'insufficient_role': {
      return 'You need editor access to create a branch.';
    }
    case 'git_worker_unavailable': {
      return 'The git service is unavailable. Try again shortly.';
    }
    case 'repository_not_connected': {
      return 'This project has no connected repository.';
    }
    case 'validation_error': {
      return 'Enter a valid branch name.';
    }
    case 'branch_exists_on_remote': {
      return 'The repository already has a branch with that name. Pick it from the branch list to switch to it.';
    }
    default: {
      return GENERIC_BRANCH_FAILURE;
    }
  }
}

interface CreateBranchFormProperties {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (name: string) => Promise<void>;
  onSwitch: (name: string) => void;
}

/**
 * The create-branch dialog's interactive body: a name field submitted to `onCreate`, plus a
 * "Switch to the new branch" option (ticked by default, since a user creating a branch nearly always
 * means to work on it) that hands the created branch to `onSwitch` — the very flow picking a branch
 * from the list takes, confirmations included. Lives in its own component, same as the commit form,
 * so a typed name/error never survives a close/reopen.
 */
function CreateBranchForm({ open, onOpenChange, onCreate, onSwitch }: CreateBranchFormProperties) {
  const [name, setName] = useState('');
  const [switchAfterCreate, setSwitchAfterCreate] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Whether this form is still on screen, so a request that settles after the dialog was
  // dismissed never touches state on its way out.
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  // A fresh open starts clean: a previous attempt's typed name/error never lingers into this one.
  useEffect(() => {
    if (open) {
      setName('');
      setSwitchAfterCreate(true);
      setError(null);
    }
  }, [open]);

  const trimmedName = name.trim();
  const canSubmit = trimmedName.length > 0 && !pending;

  const handleSubmit = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    setPending(true);
    setError(null);
    try {
      await onCreate(trimmedName);
      if (!onScreen.current) return;
      onOpenChange(false);
      if (switchAfterCreate) onSwitch(trimmedName);
    } catch (caughtError) {
      if (!onScreen.current) return;
      setError(describeBranchFailure(caughtError));
    } finally {
      if (onScreen.current) setPending(false);
    }
  };

  return (
    <AppDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={GitBranchPlus}
      title="New branch"
      description="Create a new branch from the current branch tip."
      error={error}
      onSubmit={handleSubmit}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabledReason={pending && 'Creating…'}>
            Cancel
          </Button>
          <Button type="submit" busy={pending} disabledReason={trimmedName.length === 0 && 'Enter a branch name first'}>
            {pending ? 'Creating…' : 'Create branch'}
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        <Label htmlFor={NAME_FIELD_ID}>Branch name</Label>
        <input
          id={NAME_FIELD_ID}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="feature/my-change"
          disabled={pending}
          className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        />
      </div>

      <div className="flex items-center gap-2">
        <input
          id={SWITCH_FIELD_ID}
          type="checkbox"
          checked={switchAfterCreate}
          onChange={(event) => setSwitchAfterCreate(event.target.checked)}
          disabled={pending}
          className="h-4 w-4 rounded border-input"
        />
        <Label htmlFor={SWITCH_FIELD_ID} className="font-normal">
          Switch to the new branch
        </Label>
      </div>
    </AppDialog>
  );
}

/** Props for {@link BranchSwitcher}. */
export interface BranchSwitcherProperties {
  /** The currently checked-out branch, or null while not yet loaded. */
  current: string | null;
  /** Every branch that can be switched to, the local ones first. */
  branches: BranchDto[];
  /** True while the branch list is loading. */
  loading: boolean;
  /** True while a switch is starting or its operation is being polled — disables switch actions. */
  switchPending: boolean;
  /**
   * Starts switching to the given branch.
   *
   * @param name - The branch name to switch to.
   */
  onSwitch: (name: string) => void;
  /**
   * Creates a new branch with the given name; rejects on failure so the dialog can show why. When
   * the user keeps "Switch to the new branch" ticked, `onSwitch` is called with the same name once
   * this resolves.
   *
   * @param name - The new branch's name.
   */
  onCreate: (name: string) => Promise<void>;
}

/**
 * The trigger + branch list dropdown, plus the "New branch…" create dialog. Renders even before the
 * branch list has loaded (the trigger shows a neutral label), so the header layout never shifts once
 * an editor's connected project resolves its branches.
 */
export function BranchSwitcher({
  current,
  branches,
  loading,
  switchPending,
  onSwitch,
  onCreate,
}: BranchSwitcherProperties) {
  const [createOpen, setCreateOpen] = useState(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="toolbar"
            icon={<GitBranch />}
            opens="menu"
            busy={switchPending}
            aria-label="Switch branch"
            tooltip={current === null ? 'Switch branch' : `Switch branch (now on ${current})`}
          >
            <span className="block max-w-[8rem] truncate">{current ?? (loading ? 'Loading…' : 'Branch')}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {branches.length === 0 && (
            <div className="px-2 py-1.5 text-sm text-muted-foreground">No branches found.</div>
          )}
          {branches.map((branch) => (
            <DropdownMenuItem
              key={branch.name}
              disabled={branch.isCurrent || switchPending}
              onSelect={() => {
                if (!branch.isCurrent) onSwitch(branch.name);
              }}
              className="flex items-center gap-2"
            >
              <span className="flex h-4 w-4 items-center justify-center">
                {branch.isCurrent && <Check className="h-4 w-4 text-primary" aria-hidden="true" />}
              </span>
              <span className="truncate">{branch.name}</span>
              {branch.isRemoteOnly && <span className="ml-auto pl-2 text-xs text-muted-foreground">remote</span>}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem opens="dialog" onSelect={() => setCreateOpen(true)}>
            <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
            New branch
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {createOpen && (
        <CreateBranchForm open={createOpen} onOpenChange={setCreateOpen} onCreate={onCreate} onSwitch={onSwitch} />
      )}
    </>
  );
}
