import { projectsOfPart } from '../playwright-parts';

const PROJECTS = [
  { name: 'setup' },
  { name: 'chromium-registration', dependencies: ['setup'] },
  { name: 'chromium', dependencies: ['setup'] },
  { name: 'chromium-prefs', dependencies: ['setup'] },
  { name: 'chromium-agents', dependencies: ['setup'] },
  { name: 'chromium-pdf', dependencies: ['chromium', 'chromium-prefs'] },
  { name: 'chromium-timing', dependencies: ['chromium-pdf'] },
];

const names = (part: string) => projectsOfPart(PROJECTS, part).map(({ name }) => name);

describe('projectsOfPart', () => {
  it.each([undefined, ''])('runs the whole suite for the part %p', (part) => {
    expect(projectsOfPart(PROJECTS, part)).toEqual(PROJECTS);
  });

  it('gives every project but the shared setup to exactly one part', () => {
    const divided = [...names('parallel'), ...names('serial')].filter((name) => name !== 'setup');
    expect(divided.toSorted()).toEqual(PROJECTS.map(({ name }) => name).filter((name) => name !== 'setup').toSorted());
  });

  it('starts every part from the first registration', () => {
    expect(names('parallel')).toContain('setup');
    expect(names('serial')).toContain('setup');
  });

  it('waits only for projects of the same part, and keeps their order', () => {
    const serial = projectsOfPart(PROJECTS, 'serial');
    expect(serial.find(({ name }) => name === 'chromium-pdf')?.dependencies).toEqual(['chromium-prefs']);
    expect(serial.find(({ name }) => name === 'chromium-timing')?.dependencies).toEqual(['chromium-pdf']);
  });

  it('refuses a part it does not know', () => {
    expect(() => projectsOfPart(PROJECTS, 'first')).toThrow('Set E2E_PART to one of: parallel, serial.');
  });

  it('refuses a project that belongs to no part, which CI would never run', () => {
    expect(() => projectsOfPart([...PROJECTS, { name: 'chromium-new' }], undefined)).toThrow('chromium-new');
  });
});
