/**
 * Fails the running test when something it needs is not there. Never skip instead: a skipped test
 * reads as a passing suite that checked less than it says, so whatever runs the tests has to provide
 * what they need, and a gap has to be seen.
 *
 * @param present - Whether the prerequisite is there.
 * @param instruction - What is missing and how to provide it.
 * @throws {Error} When it is missing.
 */
export function requirePrerequisite(present: boolean, instruction: string): asserts present {
  if (!present) throw new Error(instruction);
}
