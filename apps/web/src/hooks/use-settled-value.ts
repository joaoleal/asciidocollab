"use client";

import { useEffect, useState } from "react";

/** How long typing must pause before a search is sent. */
export const SEARCH_SETTLE_MS = 200;

/**
 * Follows a value once it has stopped changing, so a search asks the server once per pause and not once
 * per key.
 *
 * @param value - The value as typed.
 * @param delayMs - How long it must stay the same.
 * @returns The last value that stayed the same that long.
 */
export function useSettledValue<Value>(value: Value, delayMs: number = SEARCH_SETTLE_MS): Value {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}
