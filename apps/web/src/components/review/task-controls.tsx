'use client';

import { useEffect, useRef, useState } from 'react';
import { Bot, Calendar, ListChecks, MessageSquare, UserRound } from 'lucide-react';
import type { AssignTaskInput, ReviewAgentDto, ReviewItemDto, ReviewItemStatus } from '@asciidocollab/shared';
import { assignTask, convertReviewItem, listMentionCandidates, setTaskStatus } from '@/lib/api/review';
import { ApiError } from '@/lib/api/transport';
import { classifyDueDate, dueDateTextClass, DUE_DATE_TITLE, formatDueDate } from '@/lib/review/due-date';
import { STATUS_LABELS, STATUS_OPTIONS, STATUS_VARIANTS } from '@/lib/review/status';
import { cn } from '@/lib/utilities';
import { Button } from '@/components/ui/button';
import { badgeVariants } from '@/components/ui/badge';
import { ReviewAvatar } from './thread-card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/** The label shown when a task has no assignee. */
const UNASSIGNED_LABEL = 'Unassigned';

/** A minimal project member reference for the assignee picker. */
export interface TaskMember {
  /** The member user's id. */
  id: string;
  /** The member user's display name. */
  displayName: string;
}

/** Properties for {@link ReviewTaskControls}. */
export interface ReviewTaskControlsProperties {
  /** The owning project id (tenant key for the mutations). */
  projectId: string;
  /** The root review item these controls act on. */
  item: ReviewItemDto;
  /**
   * The project members shown in the assignee picker. Sourcing is left to the wiring task; an
   * empty list simply renders only the "Unassigned" option.
   */
  members?: TaskMember[];
  /** When true, hides every control (viewer/observer mode). */
  readOnly?: boolean;
  /** Called after any successful mutation so the owner can refetch. */
  onChanged?: () => void;
}

/** Names an agent with the member it acts for. */
function agentLabel({ agentName, userName }: ReviewAgentDto): string {
  return `${agentName} for ${userName}`;
}

/** The connected agents of the assignee menu, read when the menu opens. */
function AgentAssignees({ projectId, assignedTo, onPick }: { projectId: string; assignedTo: string | null; onPick: (grantId: string) => void }) {
  const [agents, setAgents] = useState<ReviewAgentDto[] | 'failed'>([]);

  useEffect(() => {
    let current = true;
    void listMentionCandidates(projectId).then(
      (found) => {
        if (current) setAgents(found.agents);
      },
      () => {
        if (current) setAgents('failed');
      },
    );
    return () => {
      current = false;
    };
  }, [projectId]);

  if (agents === 'failed') {
    return <p className="px-2 py-1.5 text-xs text-muted-foreground">The AI agents could not be loaded.</p>;
  }
  if (agents.length === 0) return null;
  return (
    <div role="group" aria-label="AI agents" className="mt-1 border-t pt-1">
      <span aria-hidden="true" className="block px-2 py-1 text-[11px] font-medium text-muted-foreground">
        AI agents
      </span>
      {agents.map((agent) => (
        <DropdownMenuItem key={agent.grantId} data-active={assignedTo === agent.grantId || undefined} onSelect={() => onPick(agent.grantId)}>
          {agentLabel(agent)}
        </DropdownMenuItem>
      ))}
    </div>
  );
}

/** Stops a click from bubbling to the card (which would activate the thread) before running `run`. */
function halt(event: React.MouseEvent, run: () => void): void {
  event.stopPropagation();
  run();
}

/**
 * Enhances a click on the transparent date input by opening the native picker immediately. On engines
 * without `showPicker` (or in jsdom) this is a no-op and the input still behaves as a normal focusable
 * `<input type="date">` — the user can type or use its own picker — so the date is never a dead end.
 */
function openDatePicker(input: HTMLInputElement | null): void {
  try {
    input?.showPicker?.();
  } catch {
    // showPicker throws without user activation or when disabled; the native input still works.
  }
}

/**
 * The task affordances rendered into {@link ReviewThreadCard}'s `taskControls` slot. For a comment it
 * offers a single "Convert to task" action; for a task it offers an assignee picker (project members,
 * connected agents and "Unassigned") and a due-date field. The status picker lives in the card header
 * ({@link ReviewStatusControl}) and revert-to-comment in the overflow menu ({@link RevertTaskAction}),
 * so this row stays to two chips. Every mutation goes through the frozen {@link convertReviewItem} /
 * {@link assignTask} client fns and calls `onChanged` on success. The whole set is hidden when
 * `readOnly`.
 */
export function ReviewTaskControls({
  projectId,
  item: listed,
  members = [],
  readOnly = false,
  onChanged,
}: ReviewTaskControlsProperties) {
  const [pending, setPending] = useState(false);
  // The server's answer to the last change made here, and the task as listed when it came. The answer
  // stands in until the list has caught up with it, because each change sends the assignee and the due
  // date together: a list fetched for an earlier change would otherwise undo the later one. The answer
  // leaves out an assignee, an agent or a due date the task no longer has, so those three are taken
  // from it as they are, absent included.
  const [saved, setSaved] = useState<{ listed: ReviewItemDto; answer: ReviewItemDto } | null>(null);
  const latestListed = useRef(listed);
  latestListed.current = listed;
  const answerIsNewer = saved !== null && (saved.listed === listed || saved.answer.updatedAt > listed.updatedAt);
  const item = answerIsNewer
    ? {
        ...listed,
        ...saved.answer,
        assignee: saved.answer.assignee,
        assigneeAgent: saved.answer.assigneeAgent,
        dueDate: saved.answer.dueDate,
      }
    : listed;
  const [changedMeanwhile, setChangedMeanwhile] = useState(false);
  const dueInputReference = useRef<HTMLInputElement>(null);

  if (readOnly) return null;

  const isTask = item.kind === 'task';
  const assigneeId = item.assignee?.id ?? null;
  const assigneeGrantId = item.assigneeAgent?.grantId ?? null;
  const assigneeLabel = item.assigneeAgent ? agentLabel(item.assigneeAgent) : (item.assignee?.displayName ?? UNASSIGNED_LABEL);
  const personIcon = item.assignee ? <ReviewAvatar user={item.assignee} size={16} /> : <UserRound />;
  const assigneeIcon = item.assigneeAgent ? <Bot /> : personIcon;
  const dueStatus = item.dueDate ? classifyDueDate(item.dueDate) : null;

  /** Runs `mutation`, guarding against overlap and refetching on success, or when the task changed meanwhile. */
  const run = async (mutation: () => Promise<ReviewItemDto>) => {
    if (pending) return;
    setPending(true);
    setChangedMeanwhile(false);
    try {
      const answer = await mutation();
      setSaved({ listed: latestListed.current, answer });
      onChanged?.();
    } catch (error) {
      // An agent acts on the text the person read: show the new text and let them look before trying again.
      if (error instanceof ApiError && error.code === 'ITEM_CHANGED') {
        setChangedMeanwhile(true);
        onChanged?.();
      }
      // Otherwise a later refetch reconciles; leave the current state in place.
    } finally {
      setPending(false);
    }
  };

  const handleConvert = (kind: 'comment' | 'task') =>
    run(() => convertReviewItem(projectId, item.id, { kind }));

  // An agent newly given the task acts on its text, so the version shown goes along; the server refuses a newer one.
  const seen = (grantId: string | null | undefined) => (grantId ? { seenUpdatedAt: item.updatedAt } : {});

  const handleAssign = (assignee: Omit<AssignTaskInput, 'dueDate' | 'seenUpdatedAt'>) =>
    run(() => assignTask(projectId, item.id, { ...assignee, dueDate: item.dueDate ?? null, ...seen(assignee.assigneeGrantId) }));

  // The server replaces the whole assignment, so whoever has the task goes along with a new date.
  const handleDueDate = (value: string) =>
    run(() =>
      assignTask(projectId, item.id, {
        assigneeId,
        ...(assigneeGrantId !== null && { assigneeGrantId }),
        dueDate: value || null,
        ...seen(assigneeGrantId),
      }),
    );

  if (!isTask) {
    return (
      <Button
        size="compact"
        variant="ghost"
        icon={<ListChecks />}
        busy={pending}
        data-testid="task-controls-convert"
        onClick={(event) => halt(event, () => void handleConvert('task'))}
      >
        Convert to task
      </Button>
    );
  }

  return (
    <div
      className="flex flex-wrap items-center gap-1"
      data-testid="task-controls"
      onClick={(event) => event.stopPropagation()}
    >
      {/* Assignee picker. */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="compact"
            variant="ghost"
            icon={assigneeIcon}
            opens="menu"
            busy={pending}
            aria-label={`Assignee: ${assigneeLabel}`}
            data-testid="task-controls-assignee"
          >
            <span className="block max-w-[5rem] truncate">{assigneeLabel}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem
            data-active={(assigneeId === null && assigneeGrantId === null) || undefined}
            onSelect={() => void handleAssign({ assigneeId: null })}
          >
            {UNASSIGNED_LABEL}
          </DropdownMenuItem>
          {members.map((member) => (
            <DropdownMenuItem
              key={member.id}
              data-active={assigneeId === member.id || undefined}
              onSelect={() => void handleAssign({ assigneeId: member.id })}
            >
              {member.displayName}
            </DropdownMenuItem>
          ))}
          <AgentAssignees projectId={projectId} assignedTo={assigneeGrantId} onPick={(grantId) => void handleAssign({ assigneeId: null, assigneeGrantId: grantId })} />
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Due date: the urgency-coloured date (or placeholder) behind a single themed calendar icon,
          coloured by urgency (overdue → destructive, due today → amber). A fully transparent native
          <input type="date"> overlays it, so it is the real (focusable, labelled) control on every
          engine — showPicker just enhances the click — and no browser draws its own date chrome. */}
      <span className="relative inline-flex items-center rounded-md hover:bg-accent focus-within:ring-1 focus-within:ring-ring">
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs',
            dueDateTextClass(dueStatus ?? 'upcoming'),
          )}
        >
          <Calendar className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="whitespace-nowrap tabular-nums">
            {item.dueDate ? formatDueDate(item.dueDate) : 'Due date'}
          </span>
        </span>
        <input
          ref={dueInputReference}
          type="date"
          disabled={pending}
          value={item.dueDate ?? ''}
          aria-label="Due date"
          title={DUE_DATE_TITLE[dueStatus ?? 'upcoming']}
          data-testid="task-controls-due-date"
          onClick={() => openDatePicker(dueInputReference.current)}
          onChange={(event) => void handleDueDate(event.target.value)}
          className="absolute inset-0 cursor-pointer opacity-0 focus-visible:outline-none disabled:cursor-not-allowed"
        />
      </span>
      {changedMeanwhile && (
        <p role="alert" className="w-full text-xs text-destructive" data-testid="task-controls-changed">
          This task changed after you opened it. Read it again, then give it to the agent.
        </p>
      )}
    </div>
  );
}

/** Properties for {@link ReviewStatusControl}. */
export interface ReviewStatusControlProperties {
  /** The owning project id (tenant key for the mutation). */
  projectId: string;
  /** The task whose status this control shows and edits. */
  item: ReviewItemDto;
  /** When true, renders the status as a static badge with no picker (viewer/observer mode). */
  readOnly?: boolean;
  /** Called after a successful status change so the owner can refetch. */
  onChanged?: () => void;
}

/**
 * The task status shown in {@link ReviewThreadCard}'s header, as a badge that doubles as the status
 * picker — clicking it opens the Open / In progress / Resolved / Won't fix menu. Consolidating the
 * badge and the picker keeps the status in one place instead of duplicating it in the header and the
 * controls row. Renders nothing for a non-task; a plain, non-interactive badge when `readOnly`.
 */
export function ReviewStatusControl({ projectId, item, readOnly = false, onChanged }: ReviewStatusControlProperties) {
  const [pending, setPending] = useState(false);

  if (item.kind !== 'task' || !item.status) return null;
  const status = item.status;

  if (readOnly) {
    return (
      <span className={cn(badgeVariants({ variant: STATUS_VARIANTS[status] }), 'text-[10px]')}>
        {STATUS_LABELS[status]}
      </span>
    );
  }

  const handleStatus = async (nextStatus: ReviewItemStatus) => {
    if (pending) return;
    setPending(true);
    try {
      await setTaskStatus(projectId, item.id, { status: nextStatus });
      onChanged?.();
    } catch {
      // A later refetch reconciles; leave the current state in place.
    } finally {
      setPending(false);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="compact"
          variant="outline"
          opens="menu"
          busy={pending}
          aria-label={`Status: ${STATUS_LABELS[status]}`}
          data-testid="task-controls-status"
          onClick={(event) => event.stopPropagation()}
        >
          <span className={cn('rounded px-1', badgeVariants({ variant: STATUS_VARIANTS[status] }))}>{STATUS_LABELS[status]}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {STATUS_OPTIONS.map((option) => (
          <DropdownMenuItem
            key={option}
            data-active={status === option || undefined}
            onSelect={() => void handleStatus(option)}
          >
            {STATUS_LABELS[option]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Properties for {@link RevertTaskAction}. */
export interface RevertTaskActionProperties {
  /** The owning project id (tenant key for the mutation). */
  projectId: string;
  /** The task to revert back to a plain comment. */
  item: ReviewItemDto;
  /** Hides the action entirely (viewer/observer mode). */
  readOnly?: boolean;
  /** Called after the revert succeeds so the owner can refetch. */
  onChanged?: () => void;
}

/**
 * The "Revert to comment" action for {@link ReviewThreadCard}'s `itemMenuExtra` overflow slot: a rare
 * action that would crowd the controls row, so it lives in the `⋯` menu. Rendered only for a task and
 * when not `readOnly`; the revert goes through the frozen {@link convertReviewItem} client fn.
 */
export function RevertTaskAction({ projectId, item, readOnly = false, onChanged }: RevertTaskActionProperties) {
  const [pending, setPending] = useState(false);

  if (readOnly || item.kind !== 'task') return null;

  const handleRevert = async () => {
    if (pending) return;
    setPending(true);
    try {
      await convertReviewItem(projectId, item.id, { kind: 'comment' });
      onChanged?.();
    } catch {
      // A later refetch reconciles; leave the current state in place (mirrors the other mutations).
    } finally {
      setPending(false);
    }
  };

  return (
    <DropdownMenuItem
      disabled={pending}
      data-testid="task-controls-revert"
      onSelect={() => void handleRevert()}
    >
      <MessageSquare className="mr-2 h-4 w-4" aria-hidden="true" />
      Revert to comment
    </DropdownMenuItem>
  );
}
