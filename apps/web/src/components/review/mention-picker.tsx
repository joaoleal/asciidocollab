'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { MentionCandidatesDto, MentionTargetInput } from '@asciidocollab/shared';
import { AnchoredPopup } from '@/components/ui/anchored-popup';
import { listMentionCandidates } from '@/lib/api/review';
import { cn } from '@/lib/utilities';

/** How long typing pauses before the names are asked for, in ms. */
const SEARCH_DELAY_MS = 150;
/** An `@` that starts a word, and what is typed after it, up to the caret. */
const TYPED_NAME = /(?:^|\s)@([^\n@]{0,60})$/u;

/**
 * What continues a name: with one of these behind it, the text says a longer name. A hyphen does so only
 * before a letter or digit; an apostrophe never does, so that "@Ana's" still names Ana.
 */
const NAME_CONTINUES = /^(?:[\p{L}\p{M}\p{N}_]|[-\u2010\u2011][\p{L}\p{N}])/u;

/** One entry of the list: the name that goes into the text, and whom it stands for. */
interface Candidate {
  /** The key of its target. */
  id: string;
  /** What is shown and written after the `@`. */
  label: string;
  /** The address of a person, shown beside a name another one has too. */
  email?: string;
  /** Whom to send with the comment. */
  target: MentionTargetInput;
}

/** Everybody who matches, people and agents apart. */
interface Candidates {
  /** Members of the project. */
  people: Candidate[];
  /** Connected agents, each named with the member it acts for. */
  agents: Candidate[];
}

/** The name being typed: where its `@` stands, and the text after it. */
interface TypedName {
  /** The offset of the `@`. */
  start: number;
  /** What follows it. */
  query: string;
}

const NOBODY: Candidates = { people: [], agents: [] };

/** The candidates still fitting a longer name than they were asked for, until the server answers for it. */
function stillFitting({ people, agents }: Candidates, query: string): Candidates {
  const typed = query.trim().toLowerCase();
  const fits = ({ label }: Candidate): boolean => label.toLowerCase().includes(typed);
  return { people: people.filter((candidate) => fits(candidate)), agents: agents.filter((candidate) => fits(candidate)) };
}

/** Turns the answer of the server into list entries. */
function toCandidates({ members, agents }: MentionCandidatesDto): Candidates {
  return {
    people: members.map(({ id, displayName, email }) => ({ id, label: displayName, email, target: { userId: id } })),
    agents: agents.map(({ grantId, agentName, userName }) => ({
      id: grantId,
      label: `${agentName} for ${userName}`,
      target: { grantId },
    })),
  };
}

/** Whether a text starts with a name that ends there, so that "Anabel" does not start with "Ana". */
function startsWithName(text: string, name: string): boolean {
  return text.startsWith(name) && !NAME_CONTINUES.test(text.slice(name.length));
}

/** Splits a text at every place that names somebody, as `String.split` would. */
function splitAtName(text: string, name: string): string[] {
  const parts: string[] = [];
  let partStart = 0;
  for (let at = text.indexOf('@'); at !== -1; at = text.indexOf('@', at + 1)) {
    if (at < partStart || !startsWithName(text.slice(at + 1), name)) continue;
    parts.push(text.slice(partStart, at));
    partStart = at + 1 + name.length;
  }
  return [...parts, text.slice(partStart)];
}

/**
 * Whom the text still names, of everybody picked while it was written. People of the same name read the
 * same in it: as many of them as it says the name are named, the last picked ones, since a wrong pick is
 * taken out again before the right one is made.
 */
function namedIn(text: string, picked: readonly Candidate[]): MentionTargetInput[] {
  let rest = text;
  const named: MentionTargetInput[] = [];
  // Longest first, so that "@Ana Silva" does not also count as "@Ana".
  const labels = [...new Set(picked.map(({ label }) => label))].toSorted((a, b) => b.length - a.length);
  for (const label of labels) {
    const parts = splitAtName(rest, label);
    if (parts.length === 1) continue;
    named.push(...picked.filter((candidate) => candidate.label === label).slice(1 - parts.length).map(({ target }) => target));
    rest = parts.join('');
  }
  return named;
}

/** What the picker needs of the text field it serves. */
export interface MentionPickerOptions {
  /** The project whose people and agents can be named, or null to offer nobody. */
  projectId: string | null;
  /** The text field. */
  field: RefObject<HTMLTextAreaElement | null>;
  /** The text in it. */
  text: string;
  /**
   * Replaces the text once a name was picked.
   *
   * @param text - The text with the name in it.
   */
  onText: (text: string) => void;
}

/** What the text field wires up to get a list of names while one is typed. */
export interface MentionPicker {
  /** Looks for a name being typed at the caret; call it whenever the text or the caret moves. */
  look: () => void;
  /** Closes the list. */
  close: () => void;
  /**
   * Handles the keys of an open list.
   *
   * @param event - The key pressed in the field.
   * @returns Whether the list took the key.
   */
  onKeyDown: (event: KeyboardEvent) => boolean;
  /** Whom the text names now, for sending with it. */
  named: () => MentionTargetInput[];
  /** Forgets everybody picked, once the text was sent. */
  reset: () => void;
  /** What tells a screen reader about the list. */
  fieldProperties: { 'aria-autocomplete'?: 'list'; 'aria-controls'?: string; 'aria-activedescendant'?: string };
  /** The list or the notice that it did not load, to render beside the field. */
  popup: React.ReactNode;
}

/**
 * Offers the project's people and connected agents while a name is typed after an `@`, and remembers whom
 * the text names. The focus stays in the text field.
 *
 * @param options - The project, the field and its text.
 * @returns What to wire to the field, and the list to render.
 */
export function useMentionPicker({ projectId, field, text, onText }: MentionPickerOptions): MentionPicker {
  const listId = useId();
  const [typed, setTyped] = useState<TypedName | null>(null);
  const [answer, setAnswer] = useState<Candidates & { query: string }>({ ...NOBODY, query: '' });
  const [failed, setFailed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const picked = useRef<Candidate[]>([]);
  const caretAfter = useRef<number | null>(null);

  // The caret goes behind a picked name in the commit that puts it in the field: any later, and a key
  // pressed meanwhile would land at the end of the text and the caret would then jump back over it.
  useLayoutEffect(() => {
    const caret = caretAfter.current;
    const element = field.current;
    if (caret === null || element === null) return;
    caretAfter.current = null;
    element.focus();
    element.setSelectionRange(caret, caret);
  }, [text, field]);

  const close = useCallback(() => {
    setTyped(null);
    setAnswer({ ...NOBODY, query: '' });
    setFailed(false);
  }, []);

  const look = () => {
    const element = field.current;
    if (projectId === null || element === null) return;
    const caret = element.selectionStart;
    const match = caret === element.selectionEnd ? TYPED_NAME.exec(element.value.slice(0, caret)) : null;
    const query = match?.[1];
    const start = caret - (query?.length ?? 0) - 1;
    // A name already picked is finished: what follows it is the comment again. Typed out by hand it may
    // still become a longer one, "Ana" on the way to "Ana Silva", as long as only a space follows it.
    const isFinished = (label: string): boolean =>
      query !== undefined && query !== label && startsWithName(query, label) && !(typed?.start === start && query.charAt(label.length) === ' ');
    if (query === undefined || picked.current.some(({ label }) => isFinished(label))) {
      if (typed !== null) close();
      return;
    }
    if (typed?.start === start && typed.query === query) return;
    setTyped({ start, query });
    setActiveIndex(0);
  };

  const query = typed?.query;
  useEffect(() => {
    if (projectId === null || query === undefined) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const candidates = await listMentionCandidates(projectId, query);
        if (!current) return;
        setAnswer({ ...toCandidates(candidates), query });
        setActiveIndex(0);
        setFailed(false);
      } catch {
        if (!current) return;
        setAnswer({ ...NOBODY, query });
        setFailed(true);
      }
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [projectId, query]);

  // Enter picks what the list shows, so it never shows somebody the name typed meanwhile does not fit.
  const found = query === undefined || answer.query === query ? answer : stillFitting(answer, query);
  const all = [...found.people, ...found.agents];
  const open = typed !== null && all.length > 0;
  const optionId = (index: number) => `${listId}-option-${index}`;

  const pick = (candidate: Candidate) => {
    const element = field.current;
    if (typed === null || element === null) return;
    const before = `${text.slice(0, typed.start)}@${candidate.label} `;
    caretAfter.current = before.length;
    onText(before + text.slice(typed.start + 1 + typed.query.length));
    picked.current = [...picked.current.filter(({ id }) => id !== candidate.id), candidate];
    close();
  };

  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (!open || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return false;
    switch (event.key) {
      case 'ArrowDown': {
        setActiveIndex((activeIndex + 1) % all.length);
        break;
      }
      case 'ArrowUp': {
        setActiveIndex((activeIndex + all.length - 1) % all.length);
        break;
      }
      case 'Escape': {
        close();
        break;
      }
      case 'Enter':
      case 'Tab': {
        const active = all.at(activeIndex);
        if (active !== undefined) pick(active);
        break;
      }
      default: {
        return false;
      }
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  };

  const group = (label: string, candidates: Candidate[], offset: number) =>
    candidates.length > 0 && (
      <li role="group" aria-label={label}>
        <span aria-hidden="true" className="block px-3 py-1 text-[11px] font-medium text-muted-foreground">
          {label}
        </span>
        {candidates.map((candidate, index) => (
          <div
            key={candidate.id}
            id={optionId(offset + index)}
            role="option"
            aria-selected={offset + index === activeIndex}
            // Picked on click, but the press must not take the focus out of the field.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => pick(candidate)}
            className={cn('cursor-pointer truncate px-3 py-1.5', offset + index === activeIndex && 'bg-secondary')}
          >
            {candidate.label}
            {candidate.email !== undefined && candidates.some(({ id, label }) => id !== candidate.id && label === candidate.label) && (
              <span className="text-muted-foreground"> {candidate.email}</span>
            )}
          </div>
        ))}
      </li>
    );

  return {
    look,
    close,
    onKeyDown,
    named: () => namedIn(text, picked.current),
    reset: () => {
      picked.current = [];
      close();
    },
    fieldProperties:
      projectId === null
        ? {}
        : {
            'aria-autocomplete': 'list',
            'aria-controls': open ? listId : undefined,
            'aria-activedescendant': open ? optionId(activeIndex) : undefined,
          },
    popup: open ? (
      <AnchoredPopup anchor={field} id={listId} role="listbox" aria-label="People and AI agents">
        {group('People', found.people, 0)}
        {group('AI agents', found.agents, found.people.length)}
      </AnchoredPopup>
    ) : (
      failed && (
        <p role="status" className="text-xs text-muted-foreground">
          The names could not be loaded.
        </p>
      )
    ),
  };
}
