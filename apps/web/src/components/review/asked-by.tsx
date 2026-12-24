import { MessageSquareQuote } from 'lucide-react';

/**
 * Names the member who asked an agent for what is being reviewed.
 *
 * @param props - Who asked.
 * @param props.name - Their display name.
 * @returns The line beside the agent's name.
 */
export function AskedBy({ name }: { name: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
      <MessageSquareQuote className="h-3 w-3" aria-hidden="true" />
      asked by {name}
    </span>
  );
}
