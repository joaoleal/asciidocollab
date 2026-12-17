'use client';

import { Button } from '@/components/ui/button';

interface DashboardErrorProperties {
  /** The error that was thrown. */
  error: Error & { /** Next.js server-error digest hash. */ digest?: string };
  /** Retries the failed segment by resetting the error boundary. */
  reset: () => void;
}

/** Styled error boundary for authenticated dashboard routes. */
export default function DashboardError({ error, reset }: DashboardErrorProperties) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
      <h2 className="text-xl font-semibold text-destructive">Something went wrong</h2>
      <p className="max-w-md text-sm text-muted-foreground">
        {error.message || 'An unexpected error occurred. Try refreshing the page.'}
      </p>
      <Button onClick={reset}>Try again</Button>
    </div>
  );
}
