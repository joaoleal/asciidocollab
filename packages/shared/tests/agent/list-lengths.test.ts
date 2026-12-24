import {
  AGENT_LIST_MAX_LEN,
  agentProposalSchema,
  changeAgentAccessSchema,
  directEditBatchSchema,
  openEditSessionSchema,
  updateEditSessionSchema,
} from '../../src';

/** A list of junk small enough to send and large enough to be refused for its length. */
const junk = (length: number): unknown[] => Array.from({ length }, () => ({}));

describe('lists an agent or a person sends', () => {
  it.each([
    ['the edits of a batch', () => directEditBatchSchema.safeParse({ baseVersion: 1, edits: junk(200_000) })],
    ['the suggestions of a proposal', () => agentProposalSchema.safeParse({ title: 'T', rationale: 'R', suggestions: junk(200_000) })],
    ['the files of an edit session', () => openEditSessionSchema.safeParse({ files: junk(200_000), activity: 'EDITING' })],
    ['the regions of an edit session', () => updateEditSessionSchema.safeParse({ regions: junk(200_000) })],
    ['the projects an agent is given', () => changeAgentAccessSchema.safeParse({ addProjects: junk(200_000) })],
    ['the scopes an agent is given', () => changeAgentAccessSchema.safeParse({ addScopes: junk(200_000) })],
  ])('refuses too many of %s by their number alone, not with a finding about each', (_list, parse) => {
    const result = parse();
    const tooBig = result.error?.issues.filter(({ code }) => code === 'too_big');
    expect(tooBig).toHaveLength(1);
    expect(result.error?.issues.length).toBeLessThan(5);
  });

  it('leaves the limits an administrator sets to the server, which names them', () => {
    const edit = { anchor: { lines: [1, 1] }, expected: 'a', replacement: 'b' };
    const edits = Array.from({ length: AGENT_LIST_MAX_LEN }, () => edit);
    expect(directEditBatchSchema.safeParse({ baseVersion: 1, edits }).success).toBe(true);
  });
});
