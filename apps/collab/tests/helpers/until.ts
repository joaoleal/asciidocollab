/**
 * Waits for a state other parts of a running server bring about.
 *
 * @param condition - Tells whether it is there.
 * @returns Once it is.
 */
export async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('The awaited state was never reached');
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
}
