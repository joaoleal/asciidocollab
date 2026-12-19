/**
 * @file Where the browser code reports a failure nobody else would see. The browser has no server log
 * and the app no client-side logger, so the developer console is the one place such a trace can be
 * read; every module goes through here, and eslint.config.js allows the console in this file alone.
 */

/**
 * Writes a warning: something was skipped or degraded, and the page carries on.
 *
 * @param message - What happened, in a sentence.
 * @param details - The error or values that explain it.
 */
export function reportWarning(message: string, ...details: unknown[]): void {
  console.warn(message, ...details);
}

/**
 * Writes an error: something the user expected did not happen.
 *
 * @param message - What happened, in a sentence.
 * @param details - The error or values that explain it.
 */
export function reportError(message: string, ...details: unknown[]): void {
  console.error(message, ...details);
}
