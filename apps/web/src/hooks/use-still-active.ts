'use client';

import { useEffect, useMemo, useState } from 'react';

/**
 * Keeps only the agents still inside their active window, waking up when the next window ends so an
 * agent leaves without another read.
 *
 * @param rows - The agents as last read.
 * @param endOf - The ISO time an agent's window ends, or null while it holds a live stream; a function
 *   that keeps its identity between renders.
 * @returns The agents active now, in the same order.
 */
export function useStillActive<Row>(rows: readonly Row[], endOf: (row: Row) => string | null): Row[] {
  const [wakeUps, setWakeUps] = useState(0);

  const active = useMemo(
    () => {
      const now = Date.now();
      return rows.filter((row) => {
        const end = endOf(row);
        return end === null || Date.parse(end) > now;
      });
    },
    // A wake-up asks for the same rows to be judged at a later time.
    [rows, endOf, wakeUps],
  );

  useEffect(() => {
    const ends = active.flatMap((row) => {
      const end = endOf(row);
      return end === null ? [] : [Date.parse(end)];
    });
    if (ends.length === 0) return;
    const timer = setTimeout(() => setWakeUps((count) => count + 1), Math.max(0, Math.min(...ends) - Date.now()));
    return () => clearTimeout(timer);
  }, [active, endOf]);

  return active;
}
