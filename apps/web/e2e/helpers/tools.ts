/** The tools `playwright.tools.config.ts` can run, by the name given in `E2E_TOOL`. */
const TOOLS = new Map([
  ['preview-baseline', '**/baseline/preview-baseline.tool.ts'],
  ['emit-references', '**/pdf-parity/emit-reference-inputs.tool.ts'],
  ['print-capture', '**/print-fidelity/demo-capture.tool.ts'],
  ['capture-previous-engine', '**/render-equivalence/capture-previous-engine.tool.ts'],
  // Irreversible: deletes every project of the stack NEXT_PUBLIC_API_URL points at (default :4000, the
  // development stack). Also refuses to run without RUN_DESTRUCTIVE_CLEANUP=1.
  ['delete-all-projects', '**/delete-all-projects.tool.ts'],
]);

/** Selected when no known tool is named: loading it fails the run before anything else starts. */
const NO_TOOL_NAMED = '**/no-tool-named.tool.ts';

/**
 * Picks the one file to run for a requested tool.
 *
 * @param requested - The tool named in `E2E_TOOL`, if any.
 * @returns The pattern of that tool, or of the file that refuses to run when there is no such tool.
 */
export function toolPattern(requested: string | undefined): string {
  return TOOLS.get(requested ?? '') ?? NO_TOOL_NAMED;
}

/**
 * Explains which tools exist to somebody who named none of them.
 *
 * @param requested - What `E2E_TOOL` held instead, if anything.
 * @returns The message to fail with.
 */
export function unknownToolMessage(requested: string | undefined): string {
  return `Set E2E_TOOL to one of: ${[...TOOLS.keys()].join(', ')} (got "${requested ?? ''}").`;
}
