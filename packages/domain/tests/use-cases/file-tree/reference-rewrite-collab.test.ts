import {
  rewriteReferencesForPathChanges,
  clearMainFileIfMatches,
  type ReferenceRewriteDeps, type RenderAttributesOf } from '../../../src/use-cases/file-tree/reference-rewrite';
import { MAX_INCLUDE_EXPANSIONS, MAX_INCLUDED_EVENTS } from '@asciidocollab/asciidoc-core';
import { RenameFileUseCase } from '../../../src/use-cases/file-tree/rename-file';
import { MoveFileUseCase } from '../../../src/use-cases/file-tree/move-file';
import { InMemoryFileNodeRepository } from '../../ports/file-tree/in-memory-file-node.repository';
import { InMemoryProjectFileStore } from '../../ports/storage/in-memory-project-file-store';
import { InMemoryDocumentRepository } from '../../ports/file-tree/in-memory-document.repository';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { InMemoryProjectRenderConfigRepository } from '../../ports/project/in-memory-project-render-config.repository';
import { ProjectRenderConfig } from '../../../src/entities/project-render-config';
import { ProjectRenderConfigId } from '../../../src/value-objects/ids/project-render-config-id';
import { Document } from '../../../src/entities/document';
import { Project } from '../../../src/entities/project';
import { ProjectName } from '../../../src/value-objects/project/project-name';
import { FileNode } from '../../../src/entities/file-node';
import { ProjectMember } from '../../../src/entities/project-member';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { DocumentId } from '../../../src/value-objects/ids/document-id';
import { ContentId } from '../../../src/value-objects/ids/content-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { FileNodeType } from '../../../src/value-objects/files/file-node-type';
import { FilePath } from '../../../src/value-objects/files/file-path';
import { MimeType } from '../../../src/value-objects/files/mime-type';
import { Role } from '../../../src/value-objects/identity/role';
import { InMemoryCollaborativeContentEditor } from '../../ports/storage/in-memory-collaborative-content-editor';

// Reference rewrite must treat the Yjs document as the source of truth for any referencing file
// that is a collaborative Document: it applies the corrected reference through the
// CollaborativeContentEditor port (live + persisted by the collab writeback) instead of writing
// the plain-text file store, which would be invisible to live editors and clobbered on writeback.

describe('rewriteReferencesForPathChanges — collaborative source of truth', () => {
  const projectId = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
  const rootId = FileNodeId.create('880e8400-e29b-41d4-a716-446655440004');
  const bookId = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440006');
  const bookPath = FilePath.create('/book.adoc');
  const BOOK = '= Book\n\ninclude::intro.adoc[]\n\nimage::intro.adoc[]\n';

  let fileNodeRepo: InMemoryFileNodeRepository;
  let fileStore: InMemoryProjectFileStore;
  let documentRepo: InMemoryDocumentRepository;
  let editor: InMemoryCollaborativeContentEditor;

  const pathChanges = new Map<string, string>([['intro.adoc', 'introduction.adoc']]);

  async function giveBookACollaborativeDocument(): Promise<YjsStateId> {
    const yjsStateId = YjsStateId.create('11111111-e29b-41d4-a716-446655440111');
    await documentRepo.save(
      new Document(
        DocumentId.create('22222222-e29b-41d4-a716-446655440222'),
        bookId,
        ContentId.create('33333333-e29b-41d4-a716-446655440333'),
        yjsStateId,
        MimeType.create('text/asciidoc'),
      ),
    );
    const saved = await fileStore.read(projectId, bookPath);
    editor.texts.set(yjsStateId.value, (saved?.toString('utf8') ?? '').replaceAll('\r\n', '\n'));
    return yjsStateId;
  }

  beforeEach(async () => {
    fileNodeRepo = new InMemoryFileNodeRepository();
    fileStore = new InMemoryProjectFileStore();
    documentRepo = new InMemoryDocumentRepository();
    editor = new InMemoryCollaborativeContentEditor();

    await fileNodeRepo.save(new FileNode(rootId, projectId, null, 'Root', FileNodeType.create('folder'), FilePath.create('/')));
    await fileNodeRepo.save(new FileNode(bookId, projectId, rootId, 'book.adoc', FileNodeType.create('file'), bookPath));
    await fileStore.write(projectId, bookPath, Buffer.from(BOOK));
  });

  function deps(): ReferenceRewriteDeps {
    return { fileNodeRepo, fileStore, documentRepo, collaborativeContentEditor: editor };
  }

  it('routes the rewrite through the collaborative editor and leaves the file store untouched', async () => {
    const yjsStateId = await giveBookACollaborativeDocument();

    const result = await rewriteReferencesForPathChanges(deps(), projectId, pathChanges);

    expect(result.rewrittenFiles).toBe(1);
    expect(editor.calls).toHaveLength(1);
    expect(editor.calls[0].yjsStateId).toBe(yjsStateId.value);
    expect(editor.texts.get(yjsStateId.value)).toBe(BOOK.replaceAll('intro.adoc', 'introduction.adoc'));

    // The file store is NOT written: the collab server's writeback persists the Yjs source of truth.
    const onDisk = (await fileStore.read(projectId, bookPath))!.toString('utf8');
    expect(onDisk).toBe(BOOK);
  });

  it('leaves an image that someone pointed at another folder after the first few tries', async () => {
    await fileStore.write(projectId, bookPath, Buffer.from(':imagesdir: one\n\nText.\n\nimage::a.png[]\n'));
    const yjsStateId = await giveBookACollaborativeDocument();
    editor.whileSending = (text, request) => {
      if (request === 4) return text.replace('Text.', ':imagesdir: two');
      return request < 4 ? `${text}.` : text;
    };

    const result = await rewriteReferencesForPathChanges(deps(), projectId, new Map([['one/a.png', 'one/b.png']]));

    expect(editor.texts.get(yjsStateId.value)).toBe(':imagesdir: one\n\n:imagesdir: two\n\nimage::a.png[]\n...');
    expect(result.rewrittenFiles).toBe(0);
  });

  it('warns of a reference that someone was typing in when the document never rests', async () => {
    const yjsStateId = await giveBookACollaborativeDocument();
    editor.whileSending = (text, request) => (request < 5 ? `${text}.` : text.replace('image::', 'image:: '));
    const result = await rewriteReferencesForPathChanges(deps(), projectId, pathChanges);
    expect(editor.texts.get(yjsStateId.value)).toBe('= Book\n\ninclude::introduction.adoc[]\n\nimage:: intro.adoc[]\n....');
    expect(result).toEqual({
      rewrittenFiles: 1,
      warnings: [{ path: 'book.adoc', message: 'book.adoc may still refer to the old path: someone was typing in a reference to it.' }],
    });
  });

  it('leaves an image of the same name in another images folder, also in a table', async () => {
    const book = ':imagesdir: one\n\nimage::a.png[]\n\n|===\na|image::a.png[]\n|===\n\n:imagesdir: two\n\n';
    const table = '|===\n|image::a.png[]\n|===\n';
    await fileStore.write(projectId, bookPath, Buffer.from(book + table));
    const yjsStateId = await giveBookACollaborativeDocument();
    await rewriteReferencesForPathChanges(deps(), projectId, new Map([['one/a.png', 'one/b.png']]));
    expect(editor.texts.get(yjsStateId.value)).toBe(book.replaceAll('a.png', 'b.png') + table);
  });

  it('keeps enough work for the files below one that is typed in while its many includes are followed', async () => {
    const book = 'include::part.adoc[]\n\nimage::a.png[]\n';
    await fileStore.write(projectId, bookPath, Buffer.from(book));
    for (const [digit, name, content] of [['7', 'part.adoc', ':a: 1\n'.repeat(MAX_INCLUDED_EVENTS - 1)], ['8', 'other.adoc', book]]) {
      const path = FilePath.create(`/${name}`);
      await fileNodeRepo.save(new FileNode(
        FileNodeId.create(`bb0e8400-e29b-41d4-a716-44665544000${digit}`), projectId, rootId, name, FileNodeType.create('file'), path,
      ));
      await fileStore.write(projectId, path, Buffer.from(content));
    }
    const yjsStateId = await giveBookACollaborativeDocument();
    editor.whileSending = (text, request) => (request < 5 ? `${text}more\n` : text);

    const result = await rewriteReferencesForPathChanges(deps(), projectId, new Map([['a.png', 'b.png']]));

    expect(result).toEqual({ rewrittenFiles: 2, warnings: [] });
    expect(editor.texts.get(yjsStateId.value)).toBe(`${book.replace('a.png', 'b.png')}${'more\n'.repeat(4)}`);
  });

  it('falls back to writing the file store when the referencing file has no collaborative document', async () => {
    const result = await rewriteReferencesForPathChanges(deps(), projectId, pathChanges);

    expect(result.rewrittenFiles).toBe(1);
    expect(editor.calls).toHaveLength(0);
    const onDisk = (await fileStore.read(projectId, bookPath))!.toString('utf8');
    expect(onDisk).toContain('include::introduction.adoc[]');
    expect(onDisk).toContain('image::introduction.adoc[]');
    expect(onDisk).not.toContain('intro.adoc');
  });

  it('keeps Windows line endings, in the file store and in what it asks the editor to replace', async () => {
    const book = '= Book\r\n\r\nSee xref:intro.adoc[the\r\nintroduction].\r\n\r\ninclude::intro.adoc[]\r\n';
    await fileStore.write(projectId, bookPath, Buffer.from(book));

    await rewriteReferencesForPathChanges(deps(), projectId, pathChanges);
    const stored = await fileStore.read(projectId, bookPath);
    expect(stored?.toString('utf8')).toBe(book.replaceAll('intro.adoc', 'introduction.adoc'));

    await fileStore.write(projectId, bookPath, Buffer.from(book));
    const yjsStateId = await giveBookACollaborativeDocument();
    await rewriteReferencesForPathChanges(deps(), projectId, pathChanges);
    expect(editor.texts.get(yjsStateId.value)).toBe(book.replaceAll('\r\n', '\n').replaceAll('intro.adoc', 'introduction.adoc'));
  });

  it('does not clobber the file store when the collaborative editor fails — warns instead', async () => {
    await giveBookACollaborativeDocument();
    editor.deliveryError = new Error('collab unreachable');

    const result = await rewriteReferencesForPathChanges(deps(), projectId, pathChanges);

    expect(result.rewrittenFiles).toBe(0);
    expect(result.warnings.length).toBeGreaterThan(0);
    const onDisk = (await fileStore.read(projectId, bookPath))!.toString('utf8');
    expect(onDisk).toBe(BOOK); // unchanged — no stale write that the live Y.Text would later overwrite
  });

  it('without collaborative deps, behaves exactly as before (writes the file store)', async () => {
    await giveBookACollaborativeDocument();

    const result = await rewriteReferencesForPathChanges({ fileNodeRepo, fileStore }, projectId, pathChanges);

    expect(result.rewrittenFiles).toBe(1);
    expect(editor.calls).toHaveLength(0);
    const onDisk = (await fileStore.read(projectId, bookPath))!.toString('utf8');
    expect(onDisk).toContain('include::introduction.adoc[]');
  });

  it('scans LIVE content, so a reference present only in unsaved edits is still rewritten', async () => {
    // The persisted file store has NO reference to intro.adoc; the live Yjs content (what the editor
    // shows, not yet written back) does. The scan must read live content so the reference is found
    // and rewritten through the collaborative editor — otherwise a move/rename silently misses it.
    const yjsStateId = await giveBookACollaborativeDocument();
    await fileStore.write(projectId, bookPath, Buffer.from('= Book\n\nNo references yet.\n'));
    const LIVE = '= Book\n\ninclude::intro.adoc[]\n';
    editor.texts.set(yjsStateId.value, LIVE);

    const result = await rewriteReferencesForPathChanges(
      { fileNodeRepo, fileStore, documentRepo, collaborativeContentEditor: editor, collaborativeContentReader: editor },
      projectId,
      pathChanges,
    );

    expect(result.rewrittenFiles).toBe(1);
    expect(editor.calls).toHaveLength(1);
    expect(editor.calls[0].yjsStateId).toBe(yjsStateId.value);
    expect(editor.texts.get(yjsStateId.value)).toBe('= Book\n\ninclude::introduction.adoc[]\n');
  });

  it('leaves the same text in a code sample and in a sentence alone', async () => {
    const book = 'include::intro.adoc[]\n\nWrite `+include::intro.adoc[]+`.\n\n----\nxref:intro.adoc[Intro]\n----\n\nSee xref:intro.adoc[Intro].\n';
    await fileStore.write(projectId, bookPath, Buffer.from(book));
    const yjsStateId = await giveBookACollaborativeDocument();

    const result = await rewriteReferencesForPathChanges(deps(), projectId, pathChanges);

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(editor.texts.get(yjsStateId.value)).toBe(
      'include::introduction.adoc[]\n\nWrite `+include::intro.adoc[]+`.\n\n----\nxref:intro.adoc[Intro]\n----\n\nSee xref:introduction.adoc[Intro].\n',
    );
  });

  it('changes only the path of a reference whose label repeats it', async () => {
    const book = 'See xref:intro.adoc#top[intro.adoc] and <<intro.adoc#top,intro.adoc>>.\n';
    await fileStore.write(projectId, bookPath, Buffer.from(book));

    await rewriteReferencesForPathChanges(deps(), projectId, pathChanges);

    const onDisk = await fileStore.read(projectId, bookPath);
    expect(onDisk?.toString('utf8')).toBe('See xref:introduction.adoc#top[intro.adoc] and <<introduction.adoc#top,intro.adoc>>.\n');
  });

  it('finds the references again in a document someone types in, and warns once of one that cannot be rewritten', async () => {
    const book = 'include::intro.adoc[]\n\nimage::shot.png[]\n';
    await fileStore.write(projectId, bookPath, Buffer.from(book));
    const yjsStateId = await giveBookACollaborativeDocument();
    editor.whileSending = (text, request) => (request === 1 ? `Typed.\n\n${text}` : text);

    const changes = new Map([...pathChanges, ['shot.png', 'shot%20final.png']]);
    const result = await rewriteReferencesForPathChanges(deps(), projectId, changes);

    expect(editor.texts.get(yjsStateId.value)).toBe(`Typed.\n\n${book.replace('intro', 'introduction')}`);
    expect(result.rewrittenFiles).toBe(1);
    expect(result.warnings.map((warning) => warning.message)).toEqual([expect.stringContaining('still refers to "shot.png"')]);
  });

  it('says so when no reference it found is left by the time of the write, but not of a single one removed', async () => {
    const yjsStateId = await giveBookACollaborativeDocument();
    editor.whileSending = () => '= Book\n\nimage::intro.adoc[]\n';
    const one = await rewriteReferencesForPathChanges(deps(), projectId, pathChanges);
    expect(editor.texts.get(yjsStateId.value)).toBe('= Book\n\nimage::introduction.adoc[]\n');
    // A warning would be shown as a reference that still points at the old name.
    expect(one).toEqual({ rewrittenFiles: 1, warnings: [] });

    editor.texts.set(yjsStateId.value, BOOK);
    editor.whileSending = () => '= Book\n';
    const none = await rewriteReferencesForPathChanges(deps(), projectId, pathChanges);
    expect(none.rewrittenFiles).toBe(0);
    expect(none.warnings.map((warning) => warning.message)).toEqual([expect.stringContaining('no place to rewrite is left')]);
  });
});

// Confirms RenameFileUseCase / MoveFileUseCase thread the collaborative editor through to the
// rewrite (the api wires these at the composition root), so an open referencing file is rewritten
// via the Yjs source of truth rather than clobbered through the file store.
describe('Rename/Move use cases route the rewrite through the collaborative editor', () => {
  const actor = UserId.create('550e8400-e29b-41d4-a716-446655440001');
  const projectId = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
  const rootId = FileNodeId.create('880e8400-e29b-41d4-a716-446655440004');
  const targetFolderId = FileNodeId.create('cc0e8400-e29b-41d4-a716-446655440009');
  const bookId = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440006');
  const introId = FileNodeId.create('bb0e8400-e29b-41d4-a716-446655440007');
  const bookYjs = YjsStateId.create('11111111-e29b-41d4-a716-446655440111');

  let memberRepo: InMemoryProjectMemberRepository;
  let fileNodeRepo: InMemoryFileNodeRepository;
  let fileStore: InMemoryProjectFileStore;
  let auditLogRepo: InMemoryAuditLogRepository;
  let documentRepo: InMemoryDocumentRepository;
  let editor: InMemoryCollaborativeContentEditor;

  beforeEach(async () => {
    memberRepo = new InMemoryProjectMemberRepository();
    fileNodeRepo = new InMemoryFileNodeRepository();
    fileStore = new InMemoryProjectFileStore();
    auditLogRepo = new InMemoryAuditLogRepository();
    documentRepo = new InMemoryDocumentRepository();
    editor = new InMemoryCollaborativeContentEditor();

    await fileNodeRepo.save(new FileNode(rootId, projectId, null, 'Root', FileNodeType.create('folder'), FilePath.create('/')));
    await fileNodeRepo.save(new FileNode(targetFolderId, projectId, rootId, 'sub', FileNodeType.create('folder'), FilePath.create('/sub')));
    await fileStore.createDirectory(projectId, FilePath.create('/sub'));
    await fileNodeRepo.save(new FileNode(bookId, projectId, rootId, 'book.adoc', FileNodeType.create('file'), FilePath.create('/book.adoc')));
    await fileNodeRepo.save(new FileNode(introId, projectId, rootId, 'intro.adoc', FileNodeType.create('file'), FilePath.create('/intro.adoc')));
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from('= Book\n\ninclude::intro.adoc[]\n'));
    await fileStore.write(projectId, FilePath.create('/intro.adoc'), Buffer.from('= Intro\n'));
    await documentRepo.save(
      new Document(
        DocumentId.create('22222222-e29b-41d4-a716-446655440222'),
        bookId,
        ContentId.create('33333333-e29b-41d4-a716-446655440333'),
        bookYjs,
        MimeType.create('text/asciidoc'),
      ),
    );
    await memberRepo.addMember(new ProjectMember(projectId, actor, Role.create('editor')));
  });

  it('rename routes book.adoc’s reference rewrite through the collaborative editor', async () => {
    const useCase = new RenameFileUseCase(
      memberRepo, fileNodeRepo, auditLogRepo, fileStore, undefined, undefined, documentRepo, editor,
    );

    const result = await useCase.execute(actor, introId, 'introduction.adoc', projectId);
    expect(result.success).toBe(true);
    expect(editor.calls).toHaveLength(1);
    expect(editor.calls[0].yjsStateId).toBe(bookYjs.value);
    // The file store keeps the old reference — the collab writeback owns the corrected content.
    expect((await fileStore.read(projectId, FilePath.create('/book.adoc')))!.toString('utf8')).toContain('include::intro.adoc[]');
  });

  it('move routes book.adoc’s reference rewrite through the collaborative editor', async () => {
    const useCase = new MoveFileUseCase(
      memberRepo, fileNodeRepo, fileStore, auditLogRepo, undefined, documentRepo, editor,
    );

    const result = await useCase.execute(actor, projectId, introId, targetFolderId);
    expect(result.success).toBe(true);
    expect(editor.calls).toHaveLength(1);
    expect(editor.calls[0].yjsStateId).toBe(bookYjs.value);
  });
});


describe('rewriteReferencesForPathChanges — which targets it will and will not touch', () => {
  const projectId = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
  const rootId = FileNodeId.create('880e8400-e29b-41d4-a716-446655440004');
  const bookId = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440006');
  const bookPath = FilePath.create('/book.adoc');

  let fileNodeRepo: InMemoryFileNodeRepository;
  let fileStore: InMemoryProjectFileStore;

  async function writeBook(content: string): Promise<void> {
    await fileStore.write(projectId, bookPath, Buffer.from(content));
  }

  async function bookOnDisk(): Promise<string> {
    return (await fileStore.read(projectId, bookPath))!.toString('utf8');
  }

  beforeEach(async () => {
    fileNodeRepo = new InMemoryFileNodeRepository();
    fileStore = new InMemoryProjectFileStore();
    await fileNodeRepo.save(new FileNode(rootId, projectId, null, 'Root', FileNodeType.create('folder'), FilePath.create('/')));
    await fileNodeRepo.save(new FileNode(bookId, projectId, rootId, 'book.adoc', FileNodeType.create('file'), bookPath));
  });

  it('does no work at all when nothing changed path', async () => {
    await writeBook('= Book\n\ninclude::intro.adoc[]\n');

    const result = await rewriteReferencesForPathChanges({ fileNodeRepo, fileStore }, projectId, new Map());

    expect(result).toEqual({ rewrittenFiles: 0, warnings: [] });
    expect(await bookOnDisk()).toContain('include::intro.adoc[]');
  });

  it('rewrites only the moved target, leaving anchors, templated, escaping and unrelated targets alone', async () => {
    await writeBook(
      [
        '= Book',
        '',
        'See <<intro>> for context.',
        '',
        'include::{docdir}/template.adoc[]',
        '',
        'include::../outside.adoc[]',
        '',
        'include::other.adoc[]',
        '',
        'include::intro.adoc[]',
        '',
      ].join('\n'),
    );

    const result = await rewriteReferencesForPathChanges(
      { fileNodeRepo, fileStore },
      projectId,
      new Map([['intro.adoc', 'introduction.adoc']]),
    );

    expect(result.rewrittenFiles).toBe(1);
    expect(result.warnings).toEqual([]);
    const onDisk = await bookOnDisk();
    expect(onDisk).toContain('include::introduction.adoc[]');
    expect(onDisk).toContain('See <<intro>> for context.');       // a same-file anchor, not a path
    expect(onDisk).toContain('include::{docdir}/template.adoc[]'); // templated: rewriting would lose the variable
    expect(onDisk).toContain('include::../outside.adoc[]');        // outside the sandbox: not ours to touch
    expect(onDisk).toContain('include::other.adoc[]');             // points at a file that did not move
  });

  it('rewrites an xref target and preserves its fragment', async () => {
    await writeBook('= Book\n\nSee xref:intro.adoc#overview[the overview].\n');

    const result = await rewriteReferencesForPathChanges(
      { fileNodeRepo, fileStore },
      projectId,
      new Map([['intro.adoc', 'chapters/introduction.adoc']]),
    );

    expect(result.rewrittenFiles).toBe(1);
    expect(await bookOnDisk()).toContain('xref:chapters/introduction.adoc#overview[the overview]');
  });

  it('writes nothing when a path change maps a file onto its own path', async () => {
    await writeBook('= Book\n\ninclude::intro.adoc[]\n');

    const result = await rewriteReferencesForPathChanges(
      { fileNodeRepo, fileStore },
      projectId,
      new Map([['intro.adoc', 'intro.adoc']]),
    );

    expect(result).toEqual({ rewrittenFiles: 0, warnings: [] });
    expect(await bookOnDisk()).toBe('= Book\n\ninclude::intro.adoc[]\n');
  });

  it('warns instead of writing a target that would not resolve back to the new location', async () => {
    await writeBook('= Book\n\ninclude::intro.adoc[]\n');

    const result = await rewriteReferencesForPathChanges(
      { fileNodeRepo, fileStore },
      projectId,
      // A destination a reference target cannot faithfully express: the surrounding whitespace is
      // dropped when the written target is resolved again, so it would point somewhere else.
      new Map([['intro.adoc', ' introduction.adoc']]),
    );

    expect(result.rewrittenFiles).toBe(0);
    expect(result.warnings.map((warning) => warning.message)).toEqual([
      'book.adoc still refers to "intro.adoc": a reference drops the space at the start or end of a name, so it cannot name this one.',
    ]);
    expect(await bookOnDisk()).toContain('include::intro.adoc[]');
  });

  it('escapes in each new target what that kind of reference cannot hold', async () => {
    await writeBook(
      '= Book\n\ninclude::intro.adoc[]\n\nimage::shot.png[Shot]\n\nInline image:shot.png[] and xref:intro.adoc#start[the start] and <<intro.adoc#start,again>>.\n',
    );

    const result = await rewriteReferencesForPathChanges(
      { fileNodeRepo, fileStore },
      projectId,
      new Map([
        ['intro.adoc', 'intro [draft] #2, 50%.adoc'],
        ['shot.png', 'shot [1] $&.png'],
      ]),
    );

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await bookOnDisk()).toBe(
      '= Book\n\ninclude::intro %5Bdraft] #2, 50%25.adoc[]\n\nimage::shot %5B1] $&.png[Shot]\n\n'
        + 'Inline image:shot %5B1] %24%26.png[] and xref:intro %5Bdraft] %232, 50%25.adoc#start[the start] '
        + 'and <<intro %5Bdraft] %232%2C 50%25.adoc#start,again>>.\n',
    );
  });

  it('leaves a reference and says why when no target can name the new file', async () => {
    await writeBook('= Book\n\nimage::shot.png[]\n');

    const result = await rewriteReferencesForPathChanges(
      { fileNodeRepo, fileStore },
      projectId,
      new Map([['shot.png', 'shot%20final.png']]),
    );

    expect(result.rewrittenFiles).toBe(0);
    expect(result.warnings.map((warning) => warning.message)).toEqual([
      'book.adoc still refers to "shot.png": a name holding "%" followed by two hexadecimal digits (such as "%20") is read as an escaped character, so a reference cannot name it.',
    ]);
    expect(await bookOnDisk()).toBe('= Book\n\nimage::shot.png[]\n');
  });

  it('rewrites a reference that was escaped by an earlier rename', async () => {
    await writeBook('= Book\n\ninclude::intro %5Bdraft].adoc[]\n');

    const result = await rewriteReferencesForPathChanges(
      { fileNodeRepo, fileStore },
      projectId,
      new Map([['intro [draft].adoc', 'intro {final}.adoc']]),
    );

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await bookOnDisk()).toBe('= Book\n\ninclude::intro %7Bfinal}.adoc[]\n');
  });

  it('rewrites a target that spells a bracket with a built-in attribute, and keeps a real template', async () => {
    await writeBook('= Book\n\ninclude::notes{startsb}1{endsb}.adoc[]\n\ninclude::{chapter}.adoc[]\n');

    const result = await rewriteReferencesForPathChanges(
      { fileNodeRepo, fileStore },
      projectId,
      new Map([['notes[1].adoc', 'notes[2].adoc']]),
    );

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await bookOnDisk()).toBe('= Book\n\ninclude::notes%5B2].adoc[]\n\ninclude::{chapter}.adoc[]\n');
  });

  it('warns when the live document holds no reference any more, rather than counting a rewrite', async () => {
    await writeBook('= Book\n\ninclude::intro.adoc[]\n');
    const documentRepo = new InMemoryDocumentRepository();
    const yjsStateId = YjsStateId.create('11111111-e29b-41d4-a716-446655440111');
    await documentRepo.save(
      new Document(
        DocumentId.create('22222222-e29b-41d4-a716-446655440222'),
        bookId,
        ContentId.create('33333333-e29b-41d4-a716-446655440333'),
        yjsStateId,
        MimeType.create('text/asciidoc'),
      ),
    );
    const editor = new InMemoryCollaborativeContentEditor();
    editor.whileSending = () => 'Nothing.\n';

    const result = await rewriteReferencesForPathChanges(
      { fileNodeRepo, fileStore, documentRepo, collaborativeContentEditor: editor },
      projectId,
      new Map([['intro.adoc', 'introduction.adoc']]),
    );

    expect(result.rewrittenFiles).toBe(0);
    expect(result.warnings.map((warning) => warning.message)).toEqual([
      'Could not rewrite the references in book.adoc: someone changed the text meanwhile, and no place to rewrite is left in it.',
    ]);
  });
});

describe('clearMainFileIfMatches', () => {
  const projectId = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
  const rootId = FileNodeId.create('880e8400-e29b-41d4-a716-446655440004');
  const mainId = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440006');

  let projectRepo: InMemoryProjectRepository;
  let project: Project;

  beforeEach(async () => {
    projectRepo = new InMemoryProjectRepository();
    project = new Project(projectId, ProjectName.create('Book'), null, [], rootId);
    await projectRepo.save(project);
  });

  it('clears the configuration when the predicate matches the current main file', async () => {
    project.setMainFile(mainId);
    await projectRepo.save(project);

    const cleared = await clearMainFileIfMatches(projectRepo, projectId, (id) => id.value === mainId.value);

    expect(cleared).toBe(true);
    expect((await projectRepo.findById(projectId))!.mainFileNodeId).toBeNull();
  });

  it('leaves the configuration alone when the predicate does not match', async () => {
    project.setMainFile(mainId);
    await projectRepo.save(project);

    const cleared = await clearMainFileIfMatches(projectRepo, projectId, () => false);

    expect(cleared).toBe(false);
    expect((await projectRepo.findById(projectId))!.mainFileNodeId!.value).toBe(mainId.value);
  });

  it('does nothing when no main file is configured', async () => {
    const cleared = await clearMainFileIfMatches(projectRepo, projectId, () => true);

    expect(cleared).toBe(false);
  });

  it('does nothing when the project no longer exists', async () => {
    const missing = ProjectId.create('770e8400-e29b-41d4-a716-446655440099');

    const cleared = await clearMainFileIfMatches(projectRepo, missing, () => true);

    expect(cleared).toBe(false);
  });
});

/** A main file whose image sits in a region only the PDF render takes, under that region's imagesdir. */
function pdfOnlyRegion(target: string): string {
  return `= Main\n\nifdef::backend-pdf[]\n:imagesdir: print\n\nimage::${target}[]\nendif::[]\n`;
}

/** A main file whose image only the HTML render shows, below an imagesdir only the PDF render sets. */
function htmlOnlyImage(target: string): string {
  return `= Main\n\nifdef::backend-pdf[]\n:imagesdir: print\nendif::[]\n\nifdef::backend-html5[]\nimage::${target}[]\nendif::[]\n`;
}

/** A main file whose image sits after a region that sets an imagesdir only the PDF render takes. */
function pdfImagesdirAbove(target: string): string {
  return `= Main\n\nifdef::backend-pdf[]\n:imagesdir: print\nendif::[]\n\nimage::${target}[]\n`;
}

describe('rewriteReferencesForPathChanges — image targets resolve from the project root and imagesdir', () => {
  const projectId = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
  const rootId = FileNodeId.create('880e8400-e29b-41d4-a716-446655440004');
  const mainId = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440006');
  const chapterId = FileNodeId.create('bb0e8400-e29b-41d4-a716-446655440007');
  const mainPath = FilePath.create('/main.adoc');
  const chapterPath = FilePath.create('/docs/parts/chapter.adoc');
  const actor = UserId.create('990e8400-e29b-41d4-a716-446655440005');

  let fileNodeRepo: InMemoryFileNodeRepository;
  let fileStore: InMemoryProjectFileStore;
  let projectRepo: InMemoryProjectRepository;
  let renderConfigRepo: InMemoryProjectRenderConfigRepository;
  let project: Project;

  async function write(path: FilePath, content: string): Promise<void> {
    await fileStore.write(projectId, path, Buffer.from(content));
  }

  async function read(path: FilePath): Promise<string> {
    return (await fileStore.read(projectId, path))!.toString('utf8');
  }

  async function useMainFile(): Promise<void> {
    project.setMainFile(mainId);
    await projectRepo.save(project);
  }

  async function setProjectImagesdir(imagesdir: string): Promise<void> {
    await renderConfigRepo.save(new ProjectRenderConfig(
      ProjectRenderConfigId.create('22222222-2222-4222-8222-222222222222'), projectId, { imagesdir },
    ));
  }

  function rewrite(changes: Array<[string, string]>, renderAttributes?: RenderAttributesOf) {
    return rewriteReferencesForPathChanges(
      { fileNodeRepo, fileStore, projectRepo, renderConfigRepo, ...(renderAttributes && { renderAttributes }) },
      projectId,
      new Map(changes),
    );
  }

  beforeEach(async () => {
    fileNodeRepo = new InMemoryFileNodeRepository();
    fileStore = new InMemoryProjectFileStore();
    projectRepo = new InMemoryProjectRepository();
    renderConfigRepo = new InMemoryProjectRenderConfigRepository();
    project = new Project(projectId, ProjectName.create('Book'), null, [], rootId);
    await projectRepo.save(project);
    await fileNodeRepo.save(new FileNode(rootId, projectId, null, 'Root', FileNodeType.create('folder'), FilePath.create('/')));
    await fileNodeRepo.save(new FileNode(mainId, projectId, rootId, 'main.adoc', FileNodeType.create('file'), mainPath));
    await fileNodeRepo.save(new FileNode(chapterId, projectId, rootId, 'chapter.adoc', FileNodeType.create('file'), chapterPath));
    await fileStore.createDirectory(projectId, FilePath.create('/docs'));
    await fileStore.createDirectory(projectId, FilePath.create('/docs/parts'));
  });

  it('rewrites an image in an included file against the imagesdir the main file set above the include', async () => {
    await useMainFile();
    await write(mainPath, '= Main\n:imagesdir: images\n\ninclude::docs/parts/chapter.adoc[]\n');
    await write(chapterPath, '== Chapter\n\nimage::pic.png[]\n');

    const result = await rewrite([['images/pic.png', 'images/photo.png']]);

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await read(chapterPath)).toBe('== Chapter\n\nimage::photo.png[]\n');
  });

  it.each([true, false])('rewrites an image against the imagesdir a file included above it sets (main file set: %s)', async (hasMainFile) => {
    if (hasMainFile) await useMainFile();
    await write(mainPath, '= Main\ninclude::docs/parts/chapter.adoc[]\n\nimage::pic.png[]\n');
    await write(chapterPath, ':imagesdir: images\n');

    const result = await rewrite([['images/pic.png', 'images/photo.png']]);

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await read(mainPath)).toBe('= Main\ninclude::docs/parts/chapter.adoc[]\n\nimage::photo.png[]\n');
  });

  it.each([
    ['an include the HTML render leaves out', 'ifndef::backend-html5[]\ninclude::docs/parts/chapter.adoc[]\nendif::[]\n', new Map()],
    ['an include a render option turns off', 'ifeval::["{doctype}" != "book"]\ninclude::docs/parts/chapter.adoc[]\nendif::[]\n', new Map([['doctype', 'book']])],
  ])('rewrites an image without the imagesdir of %s', async (_case, include, options) => {
    await setProjectImagesdir('images');
    await write(mainPath, `= Main\n\n${include}\nimage::pic.png[]\n`);
    await write(chapterPath, ':imagesdir: print\n');

    const result = await rewrite([['images/pic.png', 'images/photo.png']], () => new Map([...options, ['imagesdir', 'images']]));

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await read(mainPath)).toBe(`= Main\n\n${include}\nimage::photo.png[]\n`);
  });

  it('rewrites an image in a file the main file includes only under a render option', async () => {
    await useMainFile();
    const main = '= Main\n:imagesdir: img\n\nifeval::["{doctype}" == "book"]\ninclude::docs/parts/chapter.adoc[]\nendif::[]\n';
    await write(mainPath, main);
    await write(chapterPath, 'image::a.png[]\n');
    await renderConfigRepo.save(new ProjectRenderConfig(
      ProjectRenderConfigId.create('22222222-2222-4222-8222-222222222222'), projectId, { doctype: 'book' },
    ));

    const result = await rewrite([['img/a.png', 'img/b.png']], (config) => new Map([['doctype', String(config.doctype)]]));

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await read(chapterPath)).toBe('image::b.png[]\n');
  });

  it.each([
    ['only the PDF render includes', 'ifndef::backend-html5[]', {}],
    ['a doctype option opens', 'ifdef::doctype-book[]', { doctype: 'book' }],
  ])('rewrites an image in a file the main file includes where %s', async (_case, opener, config) => {
    await useMainFile();
    await write(mainPath, `= Main\n:imagesdir: img\n\n${opener}\ninclude::docs/parts/chapter.adoc[]\nendif::[]\n`);
    await write(chapterPath, 'image::logo.png[]\n');
    await renderConfigRepo.save(new ProjectRenderConfig(ProjectRenderConfigId.create('22222222-2222-4222-8222-222222222222'), projectId, config));

    const result = await rewrite([['img/logo.png', 'img/brand.png']], (saved) =>
      new Map(Object.entries(saved).map(([name, value]) => [name, String(value)])));

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await read(chapterPath)).toBe('image::brand.png[]\n');
  });

  it('rewrites an image inside a region only another render takes, under that region\'s imagesdir', async () => {
    await setProjectImagesdir('images');
    await write(mainPath, pdfOnlyRegion('a.png'));

    const result = await rewrite([['print/a.png', 'print/b.png']]);

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await read(mainPath)).toBe(pdfOnlyRegion('b.png'));
  });

  it('leaves an image alone, with a warning, when the other render reads it from a file the rename leaves', async () => {
    await setProjectImagesdir('images');
    const text = '= Main\n\nifdef::backend-pdf[]\n:imagesdir: print\nendif::[]\n\nimage::logo.png[]\n';
    await write(mainPath, text);
    await fileNodeRepo.save(new FileNode(
      FileNodeId.create('cc0e8400-e29b-41d4-a716-446655440008'), projectId, rootId, 'logo.png',
      FileNodeType.create('file'), FilePath.create('/images/logo.png'),
    ));

    const result = await rewrite([['print/logo.png', 'print/logo2.png']]);

    expect(result.rewrittenFiles).toBe(0);
    expect(result.warnings.map((warning) => warning.message)).toEqual([expect.stringContaining('main.adoc still refers to "logo.png"')]);
    expect(await read(mainPath)).toBe(text);
  });

  it('follows the rename in the one render that shows the image, whatever the other would read', async () => {
    await write(mainPath, htmlOnlyImage('chart.png'));
    for (const [id, name, path] of [
      ['cc0e8400-e29b-41d4-a716-446655440008', 'chart.png', '/chart.png'],
      ['dd0e8400-e29b-41d4-a716-446655440009', 'chart.png', '/print/chart.png'],
    ]) {
      await fileNodeRepo.save(new FileNode(FileNodeId.create(id), projectId, rootId, name, FileNodeType.create('file'), FilePath.create(path)));
    }

    const result = await rewrite([['chart.png', 'chart2.png']]);

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await read(mainPath)).toBe(htmlOnlyImage('chart2.png'));
  });

  it('follows the rename for the render that includes the file, whatever a render that never includes it would read', async () => {
    await useMainFile();
    await write(mainPath, '= Main\n:imagesdir: img\n\nifndef::backend-html5[]\ninclude::docs/parts/chapter.adoc[]\nendif::[]\n');
    await write(chapterPath, 'image::logo.png[]\n');
    await fileNodeRepo.save(new FileNode(
      FileNodeId.create('cc0e8400-e29b-41d4-a716-446655440008'), projectId, rootId, 'logo.png',
      FileNodeType.create('file'), FilePath.create('/logo.png'),
    ));

    const result = await rewrite([['img/logo.png', 'img/brand.png']]);

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await read(chapterPath)).toBe('image::brand.png[]\n');
  });

  it('leaves an image alone, with a warning, below an include too large to follow', async () => {
    await setProjectImagesdir('images');
    const text = '= Main\ninclude::docs/parts/chapter.adoc[]\n\nimage::pic.png[]\n';
    await write(mainPath, text);
    await write(chapterPath, `${':a: 1\n'.repeat(MAX_INCLUDED_EVENTS)}:imagesdir: other\n`);

    const result = await rewrite([['images/pic.png', 'images/photo.png']]);

    expect(result.rewrittenFiles).toBe(0);
    expect(result.warnings.map((warning) => warning.message)).toEqual([expect.stringContaining('main.adoc still refers to "pic.png"')]);
    expect(await read(mainPath)).toBe(text);
  });

  it('warns, below an include too large to follow, about an image the include may point at the renamed file', async () => {
    const text = '= Main\ninclude::docs/parts/chapter.adoc[]\n\nimage::pic.png[]\n';
    await write(mainPath, text);
    await write(chapterPath, `${':a: 1\n'.repeat(MAX_INCLUDED_EVENTS)}:imagesdir: pics\n`);

    const result = await rewrite([['pics/pic.png', 'pics/photo.png']]);

    expect(result.rewrittenFiles).toBe(0);
    expect(result.warnings.map((warning) => warning.message)).toEqual([expect.stringContaining('main.adoc still refers to "pic.png": it includes too much')]);
    expect(await read(mainPath)).toBe(text);
  });

  it('warns, below an include too large to follow, about an image whose target climbs out of a folder', async () => {
    const text = '= Main\ninclude::docs/parts/chapter.adoc[]\n\nimage::images/../a.png[]\n';
    await write(mainPath, text);
    await write(chapterPath, `${':a: 1\n'.repeat(MAX_INCLUDED_EVENTS)}:imagesdir: pics\n`);

    const result = await rewrite([['a.png', 'b.png']]);

    expect(result.rewrittenFiles).toBe(0);
    expect(result.warnings.map((warning) => warning.message)).toEqual([expect.stringContaining('main.adoc still refers to "images/../a.png": it includes too much')]);
    expect(await read(mainPath)).toBe(text);
  });

  it('stays quiet, below an include too large to follow, about an image no folder could point at the renamed file', async () => {
    const text = '= Main\ninclude::docs/parts/chapter.adoc[]\n\nimage::other.png[]\n';
    await write(mainPath, text);
    await write(chapterPath, `${':a: 1\n'.repeat(MAX_INCLUDED_EVENTS)}:imagesdir: pics\n`);

    const result = await rewrite([['pics/pic.png', 'pics/photo.png']]);

    expect(result).toEqual({ rewrittenFiles: 0, warnings: [] });
  });

  it('warns about an image in a file the main file reaches only after the render has spent its includes', async () => {
    await useMainFile();
    const partPath = FilePath.create('/docs/parts/part.adoc');
    const foldersPath = FilePath.create('/docs/parts/dirs.adoc');
    await fileNodeRepo.save(new FileNode(
      FileNodeId.create('ee0e8400-e29b-41d4-a716-446655440020'), projectId, rootId, 'part.adoc', FileNodeType.create('file'), partPath,
    ));
    await fileNodeRepo.save(new FileNode(
      FileNodeId.create('ee0e8400-e29b-41d4-a716-446655440021'), projectId, rootId, 'dirs.adoc', FileNodeType.create('file'), foldersPath,
    ));
    // The render expands the part as often as it expands anything, and so refuses the chapter: the image
    // never resolves against the folder the chapter's own include sets.
    await write(mainPath, `= Main\n${'include::docs/parts/part.adoc[]\n'.repeat(MAX_INCLUDE_EXPANSIONS)}include::docs/parts/chapter.adoc[]\n`);
    await write(partPath, 'Part.\n');
    await write(foldersPath, ':imagesdir: pics\n');
    const chapter = 'include::dirs.adoc[]\n\nimage::x.png[]\n';
    await write(chapterPath, chapter);

    const result = await rewrite([['pics/x.png', 'pics/y.png']]);

    expect(result.rewrittenFiles).toBe(0);
    expect(result.warnings.map((warning) => warning.message)).toEqual([expect.stringContaining('chapter.adoc still refers to "x.png": it includes too much')]);
    expect(await read(chapterPath)).toBe(chapter);
  });

  it('rewrites an image in the main file itself, whose walk counts the render\'s include limits exactly', async () => {
    await useMainFile();
    const partPath = FilePath.create('/docs/parts/part.adoc');
    await fileNodeRepo.save(new FileNode(
      FileNodeId.create('ee0e8400-e29b-41d4-a716-446655440022'), projectId, rootId, 'part.adoc', FileNodeType.create('file'), partPath,
    ));
    await write(mainPath, `= Main\n${'include::docs/parts/part.adoc[]\n'.repeat(MAX_INCLUDE_EXPANSIONS + 1)}\nimage::x.png[]\n`);
    await write(partPath, 'Part.\n');

    const result = await rewrite([['x.png', 'y.png']]);

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await read(mainPath)).toContain('image::y.png[]');
  });

  it('reads and replays about a million lines and events of included files per rename, then warns', async () => {
    await setProjectImagesdir('images');
    // Each document's two renders replay the whole chapter; reading it once costs as many lines again.
    await write(chapterPath, ':a: 1\n'.repeat(MAX_INCLUDED_EVENTS - 1));
    const documents = 8;
    for (let index = 0; index < documents; index += 1) {
      const path = FilePath.create(`/doc-${index}.adoc`);
      await fileNodeRepo.save(new FileNode(
        FileNodeId.create(`dd0e8400-e29b-41d4-a716-4466554400${String(10 + index)}`), projectId, rootId, `doc-${index}.adoc`,
        FileNodeType.create('file'), path,
      ));
      await write(path, 'include::docs/parts/chapter.adoc[]\n\nimage::pic.png[]\n');
    }

    const result = await rewrite([['images/pic.png', 'images/photo.png']]);

    // One read and four documents' two walks fit in a million; the other four documents do not.
    expect(result.rewrittenFiles).toBe(4);
    expect(result.warnings).toHaveLength(documents - 4);
    expect(result.warnings.map((warning) => warning.message)).toEqual(Array.from({ length: documents - 4 }, () => expect.stringContaining('it includes too much')));
  });

  it('rewrites an image both renders read from different folders when the rename moves both alike', async () => {
    await setProjectImagesdir('images');
    await write(mainPath, pdfImagesdirAbove('logo.png'));

    const result = await rewrite([['print/logo.png', 'print/logo2.png'], ['images/logo.png', 'images/logo2.png']]);

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await read(mainPath)).toBe(pdfImagesdirAbove('logo2.png'));
  });

  it('leaves an image alone when the renamed file only sits beside the referencing file', async () => {
    await useMainFile();
    await write(mainPath, '= Main\n:imagesdir: images\n\ninclude::docs/parts/chapter.adoc[]\n');
    await write(chapterPath, '== Chapter\n\nimage::pic.png[]\n');

    const result = await rewrite([['docs/parts/pic.png', 'docs/parts/photo.png']]);

    expect(result).toEqual({ rewrittenFiles: 0, warnings: [] });
    expect(await read(chapterPath)).toBe('== Chapter\n\nimage::pic.png[]\n');
  });

  it('writes an image target relative to imagesdir, climbing out of it when the image moves elsewhere', async () => {
    await write(mainPath, '= Main\n:imagesdir: images\n\nimage::pic.png[]\n');

    const result = await rewrite([['images/pic.png', 'art/pic.png']]);

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await read(mainPath)).toBe('= Main\n:imagesdir: images\n\nimage::../art/pic.png[]\n');
  });

  it('applies an imagesdir changed halfway through a file only to the images below the change', async () => {
    await write(mainPath, '= Main\n:imagesdir: images\n\nimage::pic.png[]\n\n:imagesdir: other\n\nimage::pic.png[]\n');

    const result = await rewrite([['other/pic.png', 'other/photo.png']]);

    expect(result).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await read(mainPath)).toBe('= Main\n:imagesdir: images\n\nimage::pic.png[]\n\n:imagesdir: other\n\nimage::photo.png[]\n');
  });

  it('uses the project imagesdir for a document that sets none, and a document imagesdir over it', async () => {
    await setProjectImagesdir('assets');
    await write(chapterPath, '== Chapter\n\nimage::logo.png[]\n');
    await write(mainPath, '= Main\n:imagesdir: images\n\nimage::logo.png[]\n');

    const result = await rewrite([['assets/logo.png', 'assets/brand.png'], ['images/logo.png', 'images/mark.png']]);

    expect(result).toEqual({ rewrittenFiles: 2, warnings: [] });
    expect(await read(chapterPath)).toBe('== Chapter\n\nimage::brand.png[]\n');
    expect(await read(mainPath)).toBe('= Main\n:imagesdir: images\n\nimage::mark.png[]\n');
  });

  it('takes an imagesdir the main file unsets above the include as unsetting the project imagesdir too', async () => {
    // Asciidoctor.js 4.0.8 with the render option `imagesdir=assets@`: main.adoc `:imagesdir!:` then
    // the include renders the chapter's `image::logo.png[]` as `src="logo.png"`, from the project root.
    await setProjectImagesdir('assets');
    await useMainFile();
    await write(mainPath, '= Main\n:imagesdir!:\n\ninclude::docs/parts/chapter.adoc[]\n');
    await write(chapterPath, '== Chapter\n\nimage::logo.png[]\n');

    const moved = await rewrite([['logo.png', 'brand.png']]);

    expect(moved).toEqual({ rewrittenFiles: 1, warnings: [] });
    expect(await read(chapterPath)).toBe('== Chapter\n\nimage::brand.png[]\n');
  });

  it('moves an image through the use case with the main file and the project imagesdir in reach', async () => {
    const memberRepo = new InMemoryProjectMemberRepository();
    await memberRepo.addMember(new ProjectMember(projectId, actor, Role.create('editor')));
    const imagesId = FileNodeId.create('cc0e8400-e29b-41d4-a716-446655440009');
    const artId = FileNodeId.create('dd0e8400-e29b-41d4-a716-44665544000a');
    const picId = FileNodeId.create('ee0e8400-e29b-41d4-a716-44665544000b');
    await fileNodeRepo.save(new FileNode(imagesId, projectId, rootId, 'images', FileNodeType.create('folder'), FilePath.create('/images')));
    await fileNodeRepo.save(new FileNode(artId, projectId, rootId, 'art', FileNodeType.create('folder'), FilePath.create('/art')));
    await fileNodeRepo.save(new FileNode(picId, projectId, imagesId, 'pic.png', FileNodeType.create('file'), FilePath.create('/images/pic.png')));
    await fileStore.createDirectory(projectId, FilePath.create('/images'));
    await fileStore.createDirectory(projectId, FilePath.create('/art'));
    await write(FilePath.create('/images/pic.png'), 'png');
    await useMainFile();
    await write(mainPath, '= Main\n:imagesdir: images\n\ninclude::docs/parts/chapter.adoc[]\n');
    await write(chapterPath, '== Chapter\n\nimage::pic.png[]\n');
    const useCase = new MoveFileUseCase(
      memberRepo, fileNodeRepo, fileStore, new InMemoryAuditLogRepository(), undefined, undefined, undefined, undefined,
      projectRepo, renderConfigRepo,
    );

    const result = await useCase.execute(actor, projectId, picId, artId);

    expect(result.success).toBe(true);
    expect(await read(chapterPath)).toBe('== Chapter\n\nimage::../art/pic.png[]\n');
  });

  it('renames an image through the use case with the project imagesdir in reach', async () => {
    const memberRepo = new InMemoryProjectMemberRepository();
    await memberRepo.addMember(new ProjectMember(projectId, actor, Role.create('editor')));
    const assetsId = FileNodeId.create('cc0e8400-e29b-41d4-a716-446655440009');
    const logoId = FileNodeId.create('ee0e8400-e29b-41d4-a716-44665544000b');
    await fileNodeRepo.save(new FileNode(assetsId, projectId, rootId, 'assets', FileNodeType.create('folder'), FilePath.create('/assets')));
    await fileNodeRepo.save(new FileNode(logoId, projectId, assetsId, 'logo.png', FileNodeType.create('file'), FilePath.create('/assets/logo.png')));
    await fileStore.createDirectory(projectId, FilePath.create('/assets'));
    await write(FilePath.create('/assets/logo.png'), 'png');
    await setProjectImagesdir('assets');
    await write(chapterPath, '== Chapter\n\nimage::logo.png[]\n');
    const useCase = new RenameFileUseCase(
      memberRepo, fileNodeRepo, new InMemoryAuditLogRepository(), fileStore, undefined, projectRepo,
      undefined, undefined, undefined, renderConfigRepo,
    );

    const result = await useCase.execute(actor, logoId, 'brand.png', projectId);

    expect(result.success).toBe(true);
    expect(await read(chapterPath)).toBe('== Chapter\n\nimage::brand.png[]\n');
  });
});
