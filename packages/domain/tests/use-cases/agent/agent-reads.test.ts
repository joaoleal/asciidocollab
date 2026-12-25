import { createHash } from 'node:crypto';
import {
  AgentRefusedError,
  AUDIT_AGENT_READ,
  AUDIT_AUTHZ_DENIED,
  CollaborativeDocumentUnavailableError,
  FileNodeId,
  GetFileOutlineUseCase,
  outlineOf,
  GetGrantedProjectUseCase,
  ListGrantedFilesUseCase,
  ListGrantedProjectsUseCase,
  ProjectId,
  ReadAgentFileUseCase,
  SearchGrantedProjectUseCase,
  SearchProjectContentUseCase,
  ValidationError,
} from '../../../src';
import type { AgentReadRequest, SearchQuery } from '../../../src';
import { InMemoryRegexEngine } from '../../ports/text/in-memory-regex-engine';
import { GRANT, OTHER_PROJECT, PROJECT, UNGRANTED_PROJECT, USER, readWorld, uuid, type ReadWorld } from './agent-read-world';

const REQUEST: AgentReadRequest = { principal: { grantId: GRANT } };
const FIRST_PAGE = { after: null, limit: 50 };

function literal(text: string): SearchQuery {
  return { text, mode: 'literal', caseSensitive: false, wholeWord: false };
}

function reasonOf(error: unknown): string | null {
  return error instanceof AgentRefusedError ? error.refusal.reason : null;
}

async function auditActions(w: ReadWorld): Promise<string[]> {
  const recorded = await w.audit.findAll();
  return recorded.map((entry) => entry.action);
}

async function storedSha256(w: ReadWorld, id: FileNodeId): Promise<string | null | undefined> {
  const asset = await w.assets.findById(id);
  return asset?.sha256;
}

function search(w: ReadWorld): SearchGrantedProjectUseCase {
  const content = new SearchProjectContentUseCase(w.members, w.fileNodes, w.fileStore, new InMemoryRegexEngine());
  return new SearchGrantedProjectUseCase(w.dependencies, content, 1_000_000);
}

async function storedText(w: ReadWorld, path: string, text: string, seq: number): Promise<void> {
  const id = await w.textFile(PROJECT, path, text, seq);
  const node = await w.fileNodes.findById(id);
  if (node !== null) await w.fileStore.write(PROJECT, node.path, Buffer.from(text));
}

/**
 * Reads what a request left behind.
 *
 * @param w - The world it ran in.
 * @returns The touches collab got and the events published.
 */
function left(w: ReadWorld) {
  return { touches: w.collaboration.touches, events: w.events.published };
}

describe('agent reads', () => {
  describe('listing granted projects', () => {
    it('shows each project the agent can read now, with role, policy and what it may do there', async () => {
      const w = await readWorld();
      const result = await new ListGrantedProjectsUseCase(w.dependencies).execute(REQUEST, FIRST_PAGE);
      if (!result.success) throw result.error;
      expect(result.value.items.map((item) => item.name).toSorted()).toEqual(['Articles', 'Book']);
      const book = result.value.items.find((item) => item.id.equals(PROJECT));
      expect(book?.role).toBe('owner');
      expect(book?.policy.mode).toBe('ALLOWED');
      expect(book?.effective).toEqual(['read', 'review.write']);
      expect(result.value.next).toBeNull();
    });

    it('leaves out a project whose owner has turned agents off', async () => {
      const w = await readWorld();
      const current = await w.policies.findByProject(OTHER_PROJECT);
      const disabled = current?.change(
        { mode: 'DISABLED', allowDirectEdits: false, allowNewFiles: false, allowGitCommits: false, allowPushRequests: false, deleteMove: 'NEVER' },
        { gitConnected: false, by: USER, at: w.clock.now() },
      );
      if (disabled !== undefined) await w.policies.save(disabled);
      const result = await new ListGrantedProjectsUseCase(w.dependencies).execute(REQUEST, FIRST_PAGE);
      if (!result.success) throw result.error;
      expect(result.value.items.map((item) => item.name)).toEqual(['Book']);
    });

    it('pages by project id', async () => {
      const w = await readWorld();
      const useCase = new ListGrantedProjectsUseCase(w.dependencies);
      const first = await useCase.execute(REQUEST, { after: null, limit: 1 });
      if (!first.success) throw first.error;
      expect(first.value.items).toHaveLength(1);
      expect(first.value.next).toBe(first.value.items[0].id.value);
      const second = await useCase.execute(REQUEST, { after: first.value.next, limit: 1 });
      if (!second.success) throw second.error;
      expect(second.value.items).toHaveLength(1);
      expect(second.value.items[0].id.equals(first.value.items[0].id)).toBe(false);
      expect(second.value.next).toBeNull();
    });

    it('refuses a revoked grant', async () => {
      const w = await readWorld();
      const grant = await w.grants.findById(GRANT);
      if (grant === null) throw new Error('grant missing');
      await w.grants.save(grant.revoke('USER', w.clock.now()));
      const result = await new ListGrantedProjectsUseCase(w.dependencies).execute(REQUEST, FIRST_PAGE);
      expect(result.success ? null : reasonOf(result.error)).toBe('grant_state');
    });

    it('records the listing', async () => {
      const w = await readWorld();
      await new ListGrantedProjectsUseCase(w.dependencies).execute(REQUEST, FIRST_PAGE);
      expect((await auditActions(w))).toContain(AUDIT_AGENT_READ);
    });
  });

  describe('showing one project', () => {
    it('shows a granted project', async () => {
      const w = await readWorld();
      const result = await new GetGrantedProjectUseCase(w.dependencies).execute(REQUEST, PROJECT);
      if (!result.success) throw result.error;
      expect(result.value.name).toBe('Book');
    });

    it('answers a project outside the grant exactly like a missing one', async () => {
      const w = await readWorld();
      const useCase = new GetGrantedProjectUseCase(w.dependencies);
      const outside = await useCase.execute(REQUEST, UNGRANTED_PROJECT);
      const missing = await useCase.execute(REQUEST, ProjectId.create(uuid(999)));
      expect(outside.success ? null : reasonOf(outside.error)).toBe('not_in_grant');
      expect(missing.success ? null : reasonOf(missing.error)).toBe('not_in_grant');
    });

    it('gives a viewer read and nothing more', async () => {
      const w = await readWorld({ role: 'viewer' });
      const result = await new GetGrantedProjectUseCase(w.dependencies).execute(REQUEST, PROJECT);
      if (!result.success) throw result.error;
      expect(result.value.effective).toEqual(['read']);
    });
  });

  describe('listing files', () => {
    it('lists text and binary files with their kind, type and binary metadata, by path', async () => {
      const w = await readWorld();
      await w.textFile(PROJECT, 'b.adoc', '= B\n', 200);
      const sha = 'c'.repeat(64);
      await w.binaryFile(PROJECT, 'a.png', Buffer.from([1, 2, 3]), 210, sha);
      const result = await new ListGrantedFilesUseCase(w.dependencies).execute(REQUEST, PROJECT, FIRST_PAGE);
      if (!result.success) throw result.error;
      expect(result.value.items).toEqual([
        { id: FileNodeId.create(uuid(210)), path: 'a.png', kind: 'binary', mediaType: 'image/png', size: 3, version: `sha256:${sha}` },
        { id: FileNodeId.create(uuid(200)), path: 'b.adoc', kind: 'text', mediaType: 'text/asciidoc', size: null, version: null },
      ]);
    });

    it('lists only the files the path patterns allow', async () => {
      const w = await readWorld({ grant: { pathPatterns: ['docs/**'] } });
      await w.textFile(PROJECT, 'docs/a.adoc', 'a', 200);
      await w.textFile(PROJECT, 'secret/b.adoc', 'b', 210);
      const result = await new ListGrantedFilesUseCase(w.dependencies).execute(REQUEST, PROJECT, FIRST_PAGE);
      if (!result.success) throw result.error;
      expect(result.value.items.map((item) => item.path)).toEqual(['docs/a.adoc']);
    });

    it('pages by path', async () => {
      const w = await readWorld();
      await w.textFile(PROJECT, 'a.adoc', 'a', 200);
      await w.textFile(PROJECT, 'b.adoc', 'b', 210);
      const useCase = new ListGrantedFilesUseCase(w.dependencies);
      const first = await useCase.execute(REQUEST, PROJECT, { after: null, limit: 1 });
      if (!first.success) throw first.error;
      expect(first.value.next).toBe('a.adoc');
      const second = await useCase.execute(REQUEST, PROJECT, { after: 'a.adoc', limit: 1 });
      if (!second.success) throw second.error;
      expect(second.value.items.map((item) => item.path)).toEqual(['b.adoc']);
      expect(second.value.next).toBeNull();
    });

    it('answers a project outside the grant as not found', async () => {
      const w = await readWorld();
      const result = await new ListGrantedFilesUseCase(w.dependencies).execute(REQUEST, UNGRANTED_PROJECT, FIRST_PAGE);
      expect(result.success ? null : reasonOf(result.error)).toBe('not_in_grant');
    });
  });

  describe('reading a file', () => {
    it('returns the live text marked as data, with its version and line count', async () => {
      const w = await readWorld();
      const id = await w.textFile(PROJECT, 'a.adoc', 'one\ntwo\nthree', 200);
      const result = await new ReadAgentFileUseCase(w.dependencies).execute(REQUEST, { projectId: PROJECT, fileNodeId: id });
      if (!result.success) throw result.error;
      if (result.value.kind !== 'text') throw new Error('expected text');
      expect(result.value.text).toEqual({ untrusted: true, text: 'one\ntwo\nthree' });
      expect(result.value.version).toBeGreaterThan(0);
      expect(result.value.lines).toEqual({ from: 1, to: 3, total: 3 });
      expect(result.value.path).toBe('a.adoc');
    });

    it('returns only the requested lines, clamped to the end', async () => {
      const w = await readWorld();
      const id = await w.textFile(PROJECT, 'a.adoc', 'one\ntwo\nthree', 200);
      const result = await new ReadAgentFileUseCase(w.dependencies).execute(REQUEST, {
        projectId: PROJECT,
        fileNodeId: id,
        lines: { from: 2, to: 10 },
      });
      if (!result.success || result.value.kind !== 'text') throw new Error('expected text');
      expect(result.value.text.text).toBe('two\nthree');
      expect(result.value.lines).toEqual({ from: 2, to: 3, total: 3 });
    });

    it('refuses a line range that starts past the end or runs backwards', async () => {
      const w = await readWorld();
      const id = await w.textFile(PROJECT, 'a.adoc', 'one', 200);
      const useCase = new ReadAgentFileUseCase(w.dependencies);
      const past = await useCase.execute(REQUEST, { projectId: PROJECT, fileNodeId: id, lines: { from: 5, to: 6 } });
      const backwards = await useCase.execute(REQUEST, { projectId: PROJECT, fileNodeId: id, lines: { from: 2, to: 1 } });
      expect(past.success ? null : past.error).toBeInstanceOf(ValidationError);
      expect(backwards.success ? null : backwards.error).toBeInstanceOf(ValidationError);
    });

    it('refuses text over the read limit, before reporting or recording a read', async () => {
      const w = await readWorld();
      await w.settings.setDefaults({ readMaxBytes: 4 });
      const id = await w.textFile(PROJECT, 'a.adoc', 'longer than four', 200);
      const result = await new ReadAgentFileUseCase(w.dependencies).execute(REQUEST, { projectId: PROJECT, fileNodeId: id });
      expect(result.success ? null : reasonOf(result.error)).toBe('limit');
      expect(w.collaboration.touches).toEqual([]);
    });

    it('tells collab the agent used the file and records the read', async () => {
      const w = await readWorld();
      const id = await w.textFile(PROJECT, 'a.adoc', 'one', 200);
      await new ReadAgentFileUseCase(w.dependencies).execute(REQUEST, { projectId: PROJECT, fileNodeId: id });
      expect(w.collaboration.touches).toEqual([{ grantId: GRANT.value, fileNodeId: id.value }]);
      expect(w.events.published).toEqual([{ projectId: PROJECT.value, event: { type: 'agents-changed' } }]);
      const recorded = await w.audit.findAll();
      const reads = recorded.filter((entry) => entry.action === AUDIT_AGENT_READ);
      expect(reads.map((entry) => entry.metadata)).toEqual([expect.objectContaining({ operation: 'file', path: 'a.adoc' })]);
    });

    it('still answers when collab cannot note the file use', async () => {
      const w = await readWorld();
      const id = await w.textFile(PROJECT, 'a.adoc', 'one', 200);
      const read = new ReadAgentFileUseCase(w.dependencies);
      const presence = w.collaboration.updateAgentPresence.bind(w.collaboration);
      w.collaboration.updateAgentPresence = async (request) => {
        w.collaboration.failNext('unavailable');
        return presence(request);
      };
      const result = await read.execute(REQUEST, { projectId: PROJECT, fileNodeId: id });
      expect(result.success).toBe(true);
      expect(w.events.published).toEqual([]);
    });

    it('reports collab being unavailable for a text read', async () => {
      const w = await readWorld();
      const id = await w.textFile(PROJECT, 'a.adoc', 'one', 200);
      w.collaboration.failNext('unavailable');
      const result = await new ReadAgentFileUseCase(w.dependencies).execute(REQUEST, { projectId: PROJECT, fileNodeId: id });
      expect(result.success ? null : result.error).toBeInstanceOf(CollaborativeDocumentUnavailableError);
    });

    it('returns a binary with its stored type and digest, computing and saving the digest when missing', async () => {
      const w = await readWorld();
      const bytes = Buffer.from('<svg/>');
      const id = await w.binaryFile(PROJECT, 'logo.svg', bytes, 210, null);
      const result = await new ReadAgentFileUseCase(w.dependencies).execute(REQUEST, { projectId: PROJECT, fileNodeId: id });
      if (!result.success || result.value.kind !== 'binary') throw new Error('expected bytes');
      const digest = createHash('sha256').update(bytes).digest('hex');
      expect(result.value).toMatchObject({ mediaType: 'image/svg+xml', size: bytes.length, sha256: digest });
      expect(result.value.bytes.equals(bytes)).toBe(true);
      expect(await storedSha256(w, id)).toBe(digest);
    });

    it('refuses a binary over the read limit without reading it', async () => {
      const w = await readWorld();
      await w.settings.setDefaults({ readMaxBytes: 2 });
      const id = await w.binaryFile(PROJECT, 'a.png', Buffer.from([1, 2, 3]), 210, null);
      const result = await new ReadAgentFileUseCase(w.dependencies).execute(REQUEST, { projectId: PROJECT, fileNodeId: id });
      expect(result.success ? null : reasonOf(result.error)).toBe('limit');
      expect(await storedSha256(w, id)).toBeNull();
    });

    it('answers a file outside the path patterns, a file of another project and a missing file alike', async () => {
      const w = await readWorld({ grant: { pathPatterns: ['docs/**'] } });
      const hidden = await w.textFile(PROJECT, 'secret/a.adoc', 'x', 200);
      const elsewhere = await w.textFile(UNGRANTED_PROJECT, 'docs/b.adoc', 'y', 210);
      const read = new ReadAgentFileUseCase(w.dependencies);
      const reasons = await Promise.all(
        [hidden, elsewhere, FileNodeId.create(uuid(990))].map(async (fileNodeId) => {
          const result = await read.execute(REQUEST, { projectId: PROJECT, fileNodeId });
          return result.success ? null : reasonOf(result.error);
        }),
      );
      expect(reasons).toEqual(['not_in_grant', 'not_in_grant', 'not_in_grant']);
      expect(w.collaboration.touches).toEqual([]);
      expect((await auditActions(w))).toContain(AUDIT_AUTHZ_DENIED);
    });
  });

  describe('outline', () => {
    it('lists sections with ids, levels and line spans, ignoring headings inside blocks', () => {
      const text = ['= Title', '', '== One', 'text', '', '----', '== not a heading', '----', '', '=== One A', '', '== Two', 'end'].join('\n');
      const sections = outlineOf('file', text);
      expect(sections.map((section) => [section.id, section.level, section.title.text, section.lines])).toEqual([
        ['_title', 0, 'Title', { from: 1, to: 13 }],
        ['_one', 1, 'One', { from: 3, to: 11 }],
        ['_one_a', 2, 'One A', { from: 10, to: 11 }],
        ['_two', 1, 'Two', { from: 12, to: 13 }],
      ]);
      expect(sections[0].title.untrusted).toBe(true);
    });

    it('finds where each section ends, looking at every heading once', () => {
      const text = ['= Book', '== One', '=== Inner', 'text', '== Two', '==== Deep', '=== Mid', '= Part'].join('\n\n');
      expect(outlineOf('file', text).map(({ level, lines }) => [level, lines.from, lines.to])).toEqual([
        [0, 1, 14], [1, 3, 8], [2, 5, 8], [1, 9, 14], [3, 11, 12], [2, 13, 14], [0, 15, 15],
      ]);
      const copies = jest.spyOn(Array.prototype, 'slice');
      try {
        outlineOf('file', '== a\n\n'.repeat(500));
        expect(copies.mock.calls.length).toBeLessThan(50);
      } finally {
        copies.mockRestore();
      }
    });

    it('lists sections written with Markdown markers or an underline, so none reaches over them', () => {
      const text = '== Intro\n\ntext\n\n## Details\n\nmore\n\nNotes\n-----\n\nend\n';
      expect(outlineOf('file', text).map(({ id, level, title, lines }) => [id, level, title.text, lines.from, lines.to])).toEqual([
        ['_intro', 1, 'Intro', 1, 4],
        ['_details', 1, 'Details', 5, 8],
        ['_notes', 1, 'Notes', 9, 13],
      ]);
    });

    it('lists a section whose title a conditional holds on its line', () => {
      const text = ':draft:\n\n== Intro\n\ntext\n\nifdef::draft[== Draft notes]\n\nmore\n';
      expect(outlineOf('file', text).map(({ id, level, title, lines }) => [id, level, title.text, lines.from, lines.to])).toEqual([
        ['_intro', 1, 'Intro', 3, 6],
        ['_draft_notes', 1, 'Draft notes', 7, 10],
      ]);
    });

    it('gives a text file outline at its version and reports the use', async () => {
      const w = await readWorld();
      const id = await w.textFile(PROJECT, 'a.adoc', '== Intro\ntext', 200);
      const result = await new GetFileOutlineUseCase(w.dependencies).execute(REQUEST, PROJECT, id);
      if (!result.success) throw result.error;
      expect(result.value.sections.map((section) => section.id)).toEqual(['_intro']);
      expect(result.value.version).toBeGreaterThan(0);
      expect(w.collaboration.touches).toHaveLength(1);
    });

    it('answers a binary and an out-of-grant file as not found', async () => {
      const w = await readWorld();
      const binary = await w.binaryFile(PROJECT, 'a.png', Buffer.from([1]), 210);
      const elsewhere = await w.textFile(UNGRANTED_PROJECT, 'b.adoc', '== B', 220);
      const outline = new GetFileOutlineUseCase(w.dependencies);
      const first = await outline.execute(REQUEST, PROJECT, binary);
      const second = await outline.execute(REQUEST, UNGRANTED_PROJECT, elsewhere);
      expect(first.success ? null : reasonOf(first.error)).toBe('not_in_grant');
      expect(second.success ? null : reasonOf(second.error)).toBe('not_in_grant');
    });
  });

  describe('counting as active', () => {
    /** The touch and the event a request about the project as a whole leaves. */
    const WORKED = { touches: [{ grantId: GRANT.value, fileNodeId: null }], events: [{ projectId: PROJECT.value, event: { type: 'agents-changed' } }] };

    it.each<[string, (w: ReadWorld) => Promise<{ success: boolean }>]>([
      ['showing the project', (w) => new GetGrantedProjectUseCase(w.dependencies).execute(REQUEST, PROJECT)],
      ['listing its files', (w) => new ListGrantedFilesUseCase(w.dependencies).execute(REQUEST, PROJECT, FIRST_PAGE)],
      ['searching it', (w) => search(w).execute(REQUEST, PROJECT, literal('x'))],
    ])('counts %s, naming no file', async (_name, run) => {
      const w = await readWorld();
      const result = await run(w);
      expect(result.success).toBe(true);
      expect(left(w)).toEqual(WORKED);
    });

    it('tells the project’s listeners once of an agent repeating a read, while collab hears of each', async () => {
      const w = await readWorld();
      const id = await w.textFile(PROJECT, 'a.adoc', 'one', 200);
      const read = new ReadAgentFileUseCase(w.dependencies);
      for (let count = 0; count < 3; count += 1) await read.execute(REQUEST, { projectId: PROJECT, fileNodeId: id });
      expect(w.collaboration.touches).toHaveLength(3);
      expect(w.events.published).toHaveLength(1);
    });

    it('counts an authorized request whose question was malformed', async () => {
      const w = await readWorld();
      const pattern = await search(w).execute(REQUEST, PROJECT, { text: '(', mode: 'regex', caseSensitive: false, wholeWord: false });
      expect(pattern.success).toBe(false);
      expect(left(w)).toEqual(WORKED);
      const lines = await readWorld();
      const id = await lines.textFile(PROJECT, 'a.adoc', 'one', 200);
      const read = await new ReadAgentFileUseCase(lines.dependencies).execute(REQUEST, { projectId: PROJECT, fileNodeId: id, lines: { from: 5, to: 6 } });
      expect(read.success).toBe(false);
      expect(left(lines)).toEqual(WORKED);
    });

    it.each<[string, (w: ReadWorld) => Promise<{ success: boolean }>]>([
      ['a project outside the grant', (w) => new GetGrantedProjectUseCase(w.dependencies).execute(REQUEST, UNGRANTED_PROJECT)],
      ['the files of a project outside the grant', (w) => new ListGrantedFilesUseCase(w.dependencies).execute(REQUEST, UNGRANTED_PROJECT, FIRST_PAGE)],
      ['a search outside the grant', (w) => search(w).execute(REQUEST, UNGRANTED_PROJECT, literal('x'))],
      ['a missing file', (w) => new ReadAgentFileUseCase(w.dependencies).execute(REQUEST, { projectId: PROJECT, fileNodeId: FileNodeId.create(uuid(990)) })],
      ['the outline of a missing file', (w) => new GetFileOutlineUseCase(w.dependencies).execute(REQUEST, PROJECT, FileNodeId.create(uuid(990)))],
    ])('does not count %s', async (_name, run) => {
      const w = await readWorld();
      const result = await run(w);
      expect(result.success).toBe(false);
      expect(left(w)).toEqual({ touches: [], events: [] });
    });

    it('does not count listing the granted projects, which names none', async () => {
      const w = await readWorld();
      await new ListGrantedProjectsUseCase(w.dependencies).execute(REQUEST, FIRST_PAGE);
      expect(left(w)).toEqual({ touches: [], events: [] });
    });
  });

  describe('search', () => {
    it('finds matches only in files the path patterns allow, with lines marked as data', async () => {
      const w = await readWorld({ grant: { pathPatterns: ['docs/**'] } });
      await storedText(w, 'docs/a.adoc', 'the needle here', 200);
      await storedText(w, 'secret/b.adoc', 'needle needle', 210);
      const result = await search(w).execute(REQUEST, PROJECT, literal('needle'));
      if (!result.success) throw result.error;
      expect(result.value.totalMatches).toBe(1);
      expect(result.value.files.map((file) => file.path)).toEqual(['docs/a.adoc']);
      expect(result.value.files[0].matches[0]).toEqual({
        line: 1,
        column: 5,
        lineText: { untrusted: true, text: 'the needle here' },
        match: { untrusted: true, text: 'needle' },
      });
    });

    it('returns at most the instance limit of matches', async () => {
      const w = await readWorld();
      await w.settings.setDefaults({ searchMaxResults: 2 });
      await storedText(w, 'a.adoc', 'x x x x', 200);
      const result = await search(w).execute(REQUEST, PROJECT, literal('x'));
      if (!result.success) throw result.error;
      expect(result.value.files[0].matches).toHaveLength(2);
      expect(result.value.capped).toBe(true);
    });

    it('answers a project outside the grant as not found', async () => {
      const w = await readWorld();
      const result = await search(w).execute(REQUEST, UNGRANTED_PROJECT, literal('x'));
      expect(result.success ? null : reasonOf(result.error)).toBe('not_in_grant');
    });
  });
});
