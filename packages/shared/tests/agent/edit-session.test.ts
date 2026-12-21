import { editSessionBodySchemas, openEditSessionSchema, updateEditSessionSchema } from '../../src';

const FILE = '550e8400-e29b-41d4-a716-446655440051';

describe('an agent’s edit session', () => {
  it('names files, regions by lines or section, and what the agent does', () => {
    const body = { files: [FILE], regions: [{ fileId: FILE, lines: [3, 9] }, { fileId: FILE, section: '_intro' }], activity: 'EDITING' };
    expect(openEditSessionSchema.parse(body)).toEqual(body);
    expect(openEditSessionSchema.parse({ files: [FILE], activity: 'READING' })).toEqual({ files: [FILE], regions: [], activity: 'READING' });
  });

  it.each([
    ['no file', { files: [], activity: 'EDITING' }],
    ['no activity', { files: [FILE] }],
    ['an activity nobody knows', { files: [FILE], activity: 'SLEEPING' }],
    ['a region without a place', { files: [FILE], regions: [{ fileId: FILE }], activity: 'EDITING' }],
    ['a region with two places', { files: [FILE], regions: [{ fileId: FILE, lines: [1, 2], section: '_a' }], activity: 'EDITING' }],
    ['lines that end before they start', { files: [FILE], regions: [{ fileId: FILE, lines: [4, 2] }], activity: 'EDITING' }],
    ['anything else', { files: [FILE], activity: 'EDITING', name: 'Bo' }],
  ])('refuses %s', (_case, body) => {
    expect(openEditSessionSchema.safeParse(body).success).toBe(false);
  });

  it('changes the regions, the activity or both, and not nothing', () => {
    expect(updateEditSessionSchema.safeParse({ regions: [] }).success).toBe(true);
    expect(updateEditSessionSchema.safeParse({ activity: 'WAITING_APPROVAL' }).success).toBe(true);
    expect(updateEditSessionSchema.safeParse({}).success).toBe(false);
    expect(updateEditSessionSchema.safeParse({ files: [FILE] }).success).toBe(false);
  });

  it('describes both bodies as JSON Schema', () => {
    const { opening, change } = editSessionBodySchemas();
    expect(opening).toMatchObject({ type: 'object', required: ['files', 'activity'], additionalProperties: false });
    expect(change).toMatchObject({ type: 'object', additionalProperties: false });
  });
});
