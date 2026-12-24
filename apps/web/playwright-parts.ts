/** What a part of the suite needs to know of a Playwright project. */
interface SuiteProject {
  /** The project's name, as `dependencies` refers to it. */
  name: string;
  /** Projects that have to finish first. */
  dependencies?: string[];
}

/** Every part starts from an empty stack, so every part runs the first registration. */
const SETUP_PROJECT = 'setup';

/**
 * The projects each part of the suite runs. CI gives each part a machine with a stack of its own, which
 * halves the wait without putting more browsers on one machine. The specs that share a setting run one at
 * a time within a project, so a project is never divided over two parts.
 */
const SUITE_PARTS: Record<string, readonly string[]> = {
  parallel: ['chromium', 'chromium-registration'],
  serial: ['chromium-prefs', 'chromium-agents', 'chromium-pdf', 'chromium-timing'],
};

/**
 * Selects the projects of one part of the suite.
 *
 * @param projects - Every project of the suite.
 * @param part - The part's name, as the `E2E_PART` variable gives it; empty or absent for the whole suite.
 * @returns The setup project and the part's own, waiting only for projects that are in the same part.
 * @throws {Error} When no part has that name, or when a project belongs to none or to several parts.
 */
export function projectsOfPart<T extends SuiteProject>(projects: readonly T[], part: string | undefined): T[] {
  const placed = [SETUP_PROJECT, ...Object.values(SUITE_PARTS).flat()].toSorted();
  const declared = projects.map(({ name }) => name).toSorted();
  if (placed.join(' ') !== declared.join(' ')) {
    throw new Error(`Every project belongs to one part of the suite. Projects: ${declared.join(', ')}. In parts: ${placed.join(', ')}.`);
  }
  if (part === undefined || part === '') return [...projects];
  if (!Object.hasOwn(SUITE_PARTS, part)) {
    throw new Error(`Set E2E_PART to one of: ${Object.keys(SUITE_PARTS).join(', ')}.`);
  }
  const selected = new Set([SETUP_PROJECT, ...SUITE_PARTS[part]]);
  return projects
    .filter(({ name }) => selected.has(name))
    .map((project) => ({
      ...project,
      ...(project.dependencies && { dependencies: project.dependencies.filter((name) => selected.has(name)) }),
    }));
}
