/**
 * Makes a repeatable sequence of random numbers, so that a failing case can be run again from its seed.
 *
 * @param seed - Any whole number; the same one gives the same sequence.
 * @returns Draws the next number, at least 0 and below 1.
 */
export function randomSequence(seed: number): () => number {
  let state = seed % 2_147_483_647;
  if (state <= 0) state += 2_147_483_646;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return (state - 1) / 2_147_483_646;
  };
}
