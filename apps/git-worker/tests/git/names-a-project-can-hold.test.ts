// A file name is anything a person would type: letters of any script, spaces, `@`, brackets, `%`, `#`,
// `?`. A pull or branch switch that brought one used to fail after git had landed, because the file
// tree took only ASCII letters, digits and `_-. `. Such names land now; a name the project can still
// not hold (a backslash, a text-direction override) is left out and named, and everything else lands.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { LiveProject } from '../helpers/live-project.js';
import { PULL, SWITCH, run } from '../helpers/conflict-scenarios.js';

const NAMES = ['Übersicht.adoc', 'logo@2x.png', 'notes (1).adoc', '[draft] {v2}.adoc', '50% #3?.adoc', '日本語 文書.adoc'];

describe.each([
  ['pull', PULL],
  ['branch switch', SWITCH],
] as const)('a %s that brings files whose names hold more than ASCII letters', (_name, scenario) => {
  it('lands every one of them in the file tree with its content', async () => {
    const project = await LiveProject.create({ 'index.adoc': 'index\n' });
    await scenario.prepare(project, async (tree) => {
      for (const name of NAMES) await writeFile(path.join(tree, name), `${name}\n`);
    });

    expect(await run(scenario, project)).toBe(scenario.clean);

    expect(await project.shownFiles()).toEqual(['index.adoc', ...NAMES].toSorted());
    expect(project.landedAnomalies).toEqual([]);
    for (const name of NAMES) expect(await readFile(path.join(project.cwd, name), 'utf8')).toBe(`${name}\n`);
    const status = await project.runner.getStatus(project.projectId);
    expect(status.success && status.value.changes).toEqual([]);
  });

  it('leaves out only the names a project can not hold, and says so', async () => {
    const project = await LiveProject.create({ 'index.adoc': 'index\n' });
    await scenario.prepare(project, async (tree) => {
      await writeFile(path.join(tree, 'Übersicht.adoc'), 'kept\n');
      await writeFile(path.join(tree, String.raw`back\slash.adoc`), 'left out\n');
      await writeFile(path.join(tree, 'cod\u202Eexe.adoc'), 'left out\n');
    });

    expect(await run(scenario, project)).toBe(scenario.clean);

    expect(await project.shownFiles()).toEqual(['index.adoc', 'Übersicht.adoc']);
    expect(project.landedAnomalies.map(({ path: entry, kind }) => ({ entry, kind })).toSorted((a, b) => a.entry.localeCompare(b.entry))).toEqual([
      { entry: String.raw`back\slash.adoc`, kind: 'content_dropped_unsupported_name' },
      { entry: 'cod\u202Eexe.adoc', kind: 'content_dropped_unsupported_name' },
    ]);
  });
});
