import type { RenamableSymbolKind } from '../../../src/use-cases/content/rename-symbol';
import { RenameSymbolUseCase } from '../../../src/use-cases/content/rename-symbol';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { InMemoryFileNodeRepository } from '../../ports/file-tree/in-memory-file-node.repository';
import { InMemoryProjectFileStore } from '../../ports/storage/in-memory-project-file-store';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { Project } from '../../../src/entities/project';
import { ProjectName } from '../../../src/value-objects/project/project-name';
import { ProjectMember } from '../../../src/entities/project-member';
import { FileNode } from '../../../src/entities/file-node';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import { Role } from '../../../src/value-objects/identity/role';
import { FileNodeType } from '../../../src/value-objects/files/file-node-type';
import { FilePath } from '../../../src/value-objects/files/file-path';
import { PermissionDeniedError } from '../../../src/errors/common/permission-denied';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { InMemoryDocumentRepository } from '../../ports/file-tree/in-memory-document.repository';
import { Document } from '../../../src/entities/document';
import { DocumentId } from '../../../src/value-objects/ids/document-id';
import { ContentId } from '../../../src/value-objects/ids/content-id';
import { YjsStateId } from '../../../src/value-objects/ids/yjs-state-id';
import { MimeType } from '../../../src/value-objects/files/mime-type';
import { InMemoryCollaborativeContentEditor } from '../../ports/storage/in-memory-collaborative-content-editor';
import { InMemoryProjectRenderConfigRepository } from '../../ports/project/in-memory-project-render-config.repository';
import { ProjectRenderConfig } from '../../../src/entities/project-render-config';
import { ProjectRenderConfigId } from '../../../src/value-objects/ids/project-render-config-id';

// Rename a section id / block anchor / attribute and update every
// `<<id>>` / `xref:` / `{attr}` reference to it across the project's documents.

const editorId = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const viewerId = UserId.create('660e8400-e29b-41d4-a716-446655440002');
const nonMember = UserId.create('770e8400-e29b-41d4-a716-446655440003');
const projectId = ProjectId.create('880e8400-e29b-41d4-a716-446655440004');
const rootId = FileNodeId.create('990e8400-e29b-41d4-a716-446655440005');
const bookId = FileNodeId.create('aa0e8400-e29b-41d4-a716-446655440006');
const chapterId = FileNodeId.create('bb0e8400-e29b-41d4-a716-446655440007');

const BOOK = '= Book\n\n[[intro]]\n== Intro\n\nSee <<intro>> and {edition}.\n\ninclude::chapter.adoc[]\n';
const CHAPTER = 'Back to <<intro,the intro>> and the cross-file <<book.adoc#intro>>.\n\nUnrelated <<other>>.\n';

describe('RenameSymbolUseCase', () => {
  let memberRepo: InMemoryProjectMemberRepository;
  let fileNodeRepo: InMemoryFileNodeRepository;
  let fileStore: InMemoryProjectFileStore;
  let auditRepo: InMemoryAuditLogRepository;
  let useCase: RenameSymbolUseCase;

  beforeEach(async () => {
    memberRepo = new InMemoryProjectMemberRepository();
    fileNodeRepo = new InMemoryFileNodeRepository();
    fileStore = new InMemoryProjectFileStore();
    auditRepo = new InMemoryAuditLogRepository();
    useCase = new RenameSymbolUseCase(memberRepo, fileNodeRepo, fileStore, auditRepo);

    await fileNodeRepo.save(new FileNode(rootId, projectId, null, 'Root', FileNodeType.create('folder'), FilePath.create('/')));
    await fileNodeRepo.save(new FileNode(bookId, projectId, rootId, 'book.adoc', FileNodeType.create('file'), FilePath.create('/book.adoc')));
    await fileNodeRepo.save(new FileNode(chapterId, projectId, rootId, 'chapter.adoc', FileNodeType.create('file'), FilePath.create('/chapter.adoc')));
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from(BOOK));
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from(CHAPTER));
    await memberRepo.addMember(new ProjectMember(projectId, editorId, Role.create('editor'), new Date()));
    await memberRepo.addMember(new ProjectMember(projectId, viewerId, Role.create('viewer'), new Date()));
  });

  const read = async (path: string): Promise<string> =>
    (await fileStore.read(projectId, FilePath.create(path)))!.toString('utf8');

  it('renames an anchor definition and every xref reference across files', async () => {
    const result = await useCase.execute(editorId, projectId, { symbolKind: 'anchor', oldName: 'intro', newName: 'overview' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.rewrittenFiles).toBe(2);

    const book = await read('/book.adoc');
    expect(book).toContain('[[overview]]');
    expect(book).toContain('See <<overview>>');
    expect(book).not.toContain('<<intro>>');
    expect(book).not.toContain('[[intro]]');

    const chapter = await read('/chapter.adoc');
    expect(chapter).toContain('<<overview,the intro>>'); // label preserved
    expect(chapter).toContain('<<book.adoc#overview>>'); // cross-file fragment rewritten, path preserved
    expect(chapter).toContain('<<other>>'); // unrelated anchor untouched
  });

  it('renames an attribute where a conditional on one line sets it, with the condition on that line', async () => {
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from('ifndef::Dir[:dir: src]\n\ninclude::{dir}/a.adoc[]\n\nifdef::web,dir[]\nText\nendif::web,dir[]\n\nifdef::dirs[Text]\n\n////\nifdef::dir[]\n////\n'));
    const result = await useCase.execute(editorId, projectId, { symbolKind: 'attribute', oldName: 'dir', newName: 'source' });
    expect(result.success).toBe(true);
    expect(await read('/book.adoc')).toBe('ifndef::source[:source: src]\n\ninclude::{source}/a.adoc[]\n\nifdef::web,dir[]\nText\nendif::web,dir[]\n\nifdef::dirs[Text]\n\n////\nifdef::dir[]\n////\n');
  });

  it('renames an attribute in the target of an include a listing holds, and leaves the sample around it', async () => {
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from(':dir: src\n\n----\ninclude::{dir}/app.rb[]\nputs "{dir}"\n----\n'));
    const result = await useCase.execute(editorId, projectId, { symbolKind: 'attribute', oldName: 'dir', newName: 'source' });
    expect(result.success).toBe(true);
    expect(await read('/book.adoc')).toBe(':source: src\n\n----\ninclude::{source}/app.rb[]\nputs "{dir}"\n----\n');
  });

  it.each([
    ['anchor', '[[taken]]\n', 'an anchor'],
    ['attribute', ':taken: 1\n', 'an attribute'],
  ] satisfies [RenamableSymbolKind, string, string][])('words the refusal of a taken %s name correctly', async (symbolKind, definition, named) => {
    const oldName = symbolKind === 'anchor' ? 'intro' : 'edition';
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from(`[[intro]]\n:edition: 2\n${definition}`));
    const result = await useCase.execute(editorId, projectId, { symbolKind, oldName, newName: 'taken' });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.message).toBe(`Cannot rename to "taken": ${named} with that name already exists`);
  });

  it('blocks a merge when the new name collides with a section id inherited from the main file', async () => {
    // book.adoc (the main file) sets `:idprefix: sec_` / `:idseparator: -` then includes chapter.adoc,
    // so the chapter's `== My Section` renders as id `sec_my-section`. Renaming the `[[foo]]` anchor to
    // `sec_my-section` would merge two distinct ids — the guard must see the INHERITED chapter id to
    // catch it, which it can only do once the main file is known.
    await fileStore.write(
      projectId,
      FilePath.create('/book.adoc'),
      Buffer.from('= Book\n:idprefix: sec_\n:idseparator: -\n\n[[foo]]\n== Foo\n\ninclude::chapter.adoc[]\n'),
    );
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from('== My Section\n\nBody.\n'));

    // Without the main file, the chapter id derives as the default `_my_section` → no collision seen →
    // the rename is (wrongly, in a real project) allowed. This is the gap the fix closes.
    const blind = await useCase.execute(editorId, projectId, { symbolKind: 'anchor', oldName: 'foo', newName: 'sec_my-section' });
    expect(blind.success).toBe(true);

    // With the main file configured, the inherited id collides and the merge is refused.
    await fileStore.write(
      projectId,
      FilePath.create('/book.adoc'),
      Buffer.from('= Book\n:idprefix: sec_\n:idseparator: -\n\n[[foo]]\n== Foo\n\ninclude::chapter.adoc[]\n'),
    );
    const projectRepo = new InMemoryProjectRepository();
    await projectRepo.save(new Project(projectId, ProjectName.create('Book'), null, [], rootId, undefined, null, bookId));
    const inheritanceAware = new RenameSymbolUseCase(
      memberRepo, fileNodeRepo, fileStore, auditRepo, undefined, undefined, undefined, undefined, projectRepo,
    );

    const result = await inheritanceAware.execute(editorId, projectId, { symbolKind: 'anchor', oldName: 'foo', newName: 'sec_my-section' });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toBeInstanceOf(ValidationError);
  });

  it('decides the conditions around what a parent sets with the project\'s render options', async () => {
    await fileStore.write(
      projectId,
      FilePath.create('/book.adoc'),
      Buffer.from('= Book\nifeval::["{doctype}" == "book"]\n:idprefix: sec_\n:idseparator: -\nendif::[]\n\n[[foo]]\n== Foo\n\ninclude::chapter.adoc[]\n'),
    );
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from('== My Section\n\nBody.\n'));
    const projectRepo = new InMemoryProjectRepository();
    await projectRepo.save(new Project(projectId, ProjectName.create('Book'), null, [], rootId, undefined, null, bookId));
    const renderConfigRepo = new InMemoryProjectRenderConfigRepository();
    await renderConfigRepo.save(new ProjectRenderConfig(
      ProjectRenderConfigId.create('22222222-2222-4222-8222-222222222222'), projectId, { doctype: 'book' },
    ));
    const withOptions = new RenameSymbolUseCase(
      memberRepo, fileNodeRepo, fileStore, auditRepo, undefined, undefined, undefined, undefined, projectRepo,
      renderConfigRepo, (config) => new Map([['doctype', String(config.doctype)]]),
    );

    // The chapter's heading takes the book's prefix only when the book is rendered as a book, so the
    // new name collides with it there.
    const result = await withOptions.execute(editorId, projectId, { symbolKind: 'anchor', oldName: 'foo', newName: 'sec_my-section' });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toBeInstanceOf(ValidationError);
  });

  it('sees the headings of a file with Windows line endings, and keeps those', async () => {
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from(':edition: 2\r\n\r\nThe {edition} edition.\r\n\r\n== My Section\r\n'));
    const renamed = await useCase.execute(editorId, projectId, { symbolKind: 'attribute', oldName: 'edition', newName: 'revision' });
    expect(renamed.success).toBe(true);
    expect(await read('/book.adoc')).toBe(':revision: 2\r\n\r\nThe {revision} edition.\r\n\r\n== My Section\r\n');

    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from('[[foo]]\n'));
    const merged = await useCase.execute(editorId, projectId, { symbolKind: 'anchor', oldName: 'foo', newName: '_my_section' });
    expect(merged.success).toBe(false);
  });

  it('renames an attribute definition and references case-insensitively', async () => {
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from(':edition: 2\n\nThis is the {edition} edition; also {Edition}.\n'));
    const result = await useCase.execute(editorId, projectId, { symbolKind: 'attribute', oldName: 'edition', newName: 'revision' });
    expect(result.success).toBe(true);
    if (!result.success) return;

    const book = await read('/book.adoc');
    expect(book).toContain(':revision: 2');
    expect(book).toContain('{revision} edition');
    expect(book).toContain('also {revision}'); // {Edition} matched case-insensitively
    expect(book).not.toMatch(/\{edition\}|\{Edition\}|:edition:/);
  });

  it('denies a viewer (no edit permission) and writes nothing', async () => {
    const before = await read('/book.adoc');
    const result = await useCase.execute(viewerId, projectId, { symbolKind: 'anchor', oldName: 'intro', newName: 'overview' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(PermissionDeniedError);
    expect(await read('/book.adoc')).toBe(before);
  });

  it('denies a non-member', async () => {
    const result = await useCase.execute(nonMember, projectId, { symbolKind: 'anchor', oldName: 'intro', newName: 'overview' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(PermissionDeniedError);
  });

  it('rejects an invalid new anchor name and writes nothing', async () => {
    const before = await read('/book.adoc');
    const result = await useCase.execute(editorId, projectId, { symbolKind: 'anchor', oldName: 'intro', newName: '1 bad name' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(await read('/book.adoc')).toBe(before);
  });

  it('refuses to rename onto an id that is already defined (would merge symbols)', async () => {
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from('[[summary]]\n== Summary\n\n<<intro>>\n'));
    const before = await read('/book.adoc');
    const result = await useCase.execute(editorId, projectId, { symbolKind: 'anchor', oldName: 'intro', newName: 'summary' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(await read('/book.adoc')).toBe(before);
  });

  it('records a success audit entry on rename', async () => {
    await useCase.execute(editorId, projectId, { symbolKind: 'anchor', oldName: 'intro', newName: 'overview' });
    const logs = await auditRepo.findByProjectId(projectId);
    expect(logs.some((log) => log.action === 'symbol.renamed')).toBe(true);
  });

  // Feature 033: the in-editor rename suggestion fires AFTER the author has already retyped the
  // definition, so the document already carries the new name. `definitionAlreadyRenamed` tells the
  // use case to propagate the rename to the remaining old-name references without treating the
  // (expected) new-name definition as a merge conflict.
  it('with definitionAlreadyRenamed, rewrites lingering old-name references and does not flag the new definition as a conflict', async () => {
    // The definition is already `:revision:`; a stale `{edition}` reference remains.
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from(':revision: 2\n\nThis is the {edition} edition.\n'));
    const result = await useCase.execute(editorId, projectId, {
      symbolKind: 'attribute',
      oldName: 'edition',
      newName: 'revision',
      definitionAlreadyRenamed: true,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    const book = await read('/book.adoc');
    expect(book).toContain(':revision: 2'); // definition untouched
    expect(book).toContain('{revision} edition'); // reference propagated
    expect(book).not.toContain('{edition}');
  });

  it('with definitionAlreadyRenamed, renames a default another file gives the old name', async () => {
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from(':revision: 2\n\ninclude::chapter.adoc[]\n'));
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from('ifndef::edition[:edition: 1]\n\nThe {edition} edition.\n'));
    const input = { symbolKind: 'attribute', oldName: 'edition', newName: 'revision', definitionAlreadyRenamed: true } as const;
    const renamed = await useCase.execute(editorId, projectId, input);
    expect(renamed.success).toBe(true);
    expect(await read('/chapter.adoc')).toBe('ifndef::revision[:revision: 1]\n\nThe {revision} edition.\n');
    // Under another condition it is a definition of its own.
    for (const condition of ['ifndef::web', 'ifdef::edition', 'ifndef::edition+web']) {
      await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from(`${condition}[:edition: 1]\n`));
      const refused = await useCase.execute(editorId, projectId, input);
      expect(refused.success).toBe(false);
    }
  });

  it('an undo takes a default of the old name for its own, but refuses another attribute of that name', async () => {
    const undo = { symbolKind: 'attribute', oldName: 'revision', newName: 'edition', continuesRename: true } as const;
    const put = (path: string, text: string) => fileStore.write(projectId, FilePath.create(path), Buffer.from(text));
    // The rename left the default, so it still has the old name.
    await put('/book.adoc', ':revision: 2\n\nThe {revision}.\n');
    await put('/chapter.adoc', 'ifndef::edition[:edition: 1]\n');
    expect(await useCase.execute(editorId, projectId, { ...undo, continuesRename: false })).toMatchObject({ success: false });
    expect(await useCase.execute(editorId, projectId, undo)).toMatchObject({ success: true });
    expect(await read('/book.adoc')).toBe(':edition: 2\n\nThe {edition}.\n');

    // A first try brought both definitions back, and left a reference.
    await put('/book.adoc', ':edition: 2\n\nThe {revision}.\n');
    expect(await useCase.execute(editorId, projectId, { ...undo, definitionAlreadyRenamed: true })).toMatchObject({ success: true });
    expect(await read('/book.adoc')).toBe(':edition: 2\n\nThe {edition}.\n');

    await put('/book.adoc', ':revision: 2\n');
    await put('/chapter.adoc', ':edition: 1\n');
    expect(await useCase.execute(editorId, projectId, undo)).toMatchObject({ success: false });
  });

  it('with definitionAlreadyRenamed, STILL blocks a genuine merge when the old name is also still defined', async () => {
    // Both `:edition:` and `:revision:` exist as distinct attributes: the flag must not be able to
    // merge them (guards against a caller misusing the flag to bypass the server conflict check).
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from(':edition: 1\n:revision: 2\n\n{edition}\n'));
    const before = await read('/book.adoc');
    const result = await useCase.execute(editorId, projectId, {
      symbolKind: 'attribute',
      oldName: 'edition',
      newName: 'revision',
      definitionAlreadyRenamed: true,
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(await read('/book.adoc')).toBe(before); // nothing rewritten
  });

  it('with definitionAlreadyRenamed, renames an explicit-anchored heading without a false merge-block', async () => {
    // The author retyped `[[intro]]` → `[[overview]]` above `== Intro`, which emits BOTH a section
    // and an anchor named `overview` (the section inherits the explicit id). That single logical id
    // must not be double-counted as a two-symbol merge; the lingering `<<intro>>` must still rewrite.
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from('[[overview]]\n== Intro\n\nSee <<intro>>.\n'));
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from('No references.\n'));
    const result = await useCase.execute(editorId, projectId, {
      symbolKind: 'anchor',
      oldName: 'intro',
      newName: 'overview',
      definitionAlreadyRenamed: true,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    const book = await read('/book.adoc');
    expect(book).toContain('See <<overview>>');
    expect(book).not.toContain('<<intro>>');
  });

  it('with definitionAlreadyRenamed, renames a heading despite an unrelated same-id section in another file', async () => {
    // The author retyped `== Section title` → `== New Title` in book.adoc; a `<<_section_title>>`
    // reference lingers. chapter.adoc independently has its OWN `== Section title` deriving the same
    // auto-id `_section_title`. Those are DISTINCT sections — the coincidental id must not trip the
    // merge guard (previously it did: Apply silently failed). The reference must still rewrite, and the
    // unrelated section must stay untouched.
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from('<<_section_title>>\n\n== New Title\n'));
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from('== Section title\n\nbody\n'));
    const result = await useCase.execute(editorId, projectId, {
      symbolKind: 'anchor',
      oldName: '_section_title',
      newName: '_new_title',
      definitionAlreadyRenamed: true,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(await read('/book.adoc')).toContain('<<_new_title>>');
    expect(await read('/book.adoc')).not.toContain('<<_section_title>>');
    expect(await read('/chapter.adoc')).toBe('== Section title\n\nbody\n'); // unrelated section untouched
  });

  it('with definitionAlreadyRenamed, does not clobber an unrelated file\'s own reference to its same-id section', async () => {
    // chapter.adoc independently has `== Section title` AND its own `<<_section_title>>` pointing at it.
    // Renaming book's (already-retitled) heading must rewrite book's lingering reference but leave
    // chapter untouched — chapter's reference resolves to chapter's OWN section, so rewriting it would
    // dangle it (its heading keeps the old id).
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from('<<_section_title>>\n\n== New Title\n'));
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from('== Section title\n\nSee <<_section_title>>.\n'));
    const result = await useCase.execute(editorId, projectId, {
      symbolKind: 'anchor',
      oldName: '_section_title',
      newName: '_new_title',
      definitionAlreadyRenamed: true,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(await read('/book.adoc')).toContain('<<_new_title>>');
    expect(await read('/chapter.adoc')).toBe('== Section title\n\nSee <<_section_title>>.\n'); // local ref intact
  });

  it('rewrites references in a file that declares the id with an explicit anchor even though a section shares it', async () => {
    // `[[intro]]` above `== Intro` gives the section the explicit id `intro`, so the file owns the id
    // via an ANCHOR (not a bare derived section). `<<intro>>` there must still be rewritten — the
    // `ownsIdViaLocalSection` exception (a section alone would keep its references; a section declared
    // by an explicit anchor does not).
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from('[[intro]]\n== Intro\n\nSee <<intro>>.\n'));
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from('No references.\n'));
    const result = await useCase.execute(editorId, projectId, { symbolKind: 'anchor', oldName: 'intro', newName: 'overview' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    const book = await read('/book.adoc');
    expect(book).toContain('[[overview]]');
    expect(book).toContain('See <<overview>>'); // reference followed the explicit-anchor rename
    expect(book).not.toContain('<<intro>>');
  });

  it('with definitionAlreadyRenamed, renames a heading onto an id an unrelated file\'s section already derives', async () => {
    // The author retitled `== Foo` → `== Bar` in book (new id `_bar`), with a lingering `<<_foo>>`.
    // chapter independently has its own `== Bar` (also `_bar`). Those are DISTINCT sections, so the new
    // id is not a collision — Apply must proceed (previously the merge guard refused, so it silently
    // no-oped), rewriting only book's reference.
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from('<<_foo>>\n\n== Bar\n'));
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from('== Bar\n\nbody\n'));
    const result = await useCase.execute(editorId, projectId, {
      symbolKind: 'anchor',
      oldName: '_foo',
      newName: '_bar',
      definitionAlreadyRenamed: true,
      renamedDefinitionIsSection: true,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(await read('/book.adoc')).toContain('<<_bar>>');
    expect(await read('/chapter.adoc')).toBe('== Bar\n\nbody\n'); // unrelated section untouched
  });

  it('with renamedDefinitionIsSection, blocks a heading rename onto an id an explicit anchor already holds', async () => {
    // `:idprefix:` (empty) makes `== Bar` derive the letter-started id `bar`, which an explicit `[[bar]]`
    // anchor in chapter can also carry (a `_`-prefixed derived id never could — anchor ids must start
    // with a letter). The retyped heading is a section (contributes 0 to the new-name count), so the
    // anchor is a genuine collision the server must reject independently — matching the client. Without
    // the section flag the baseline of 1 would wrongly let this through.
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from(':idprefix:\n\n<<foo>>\n\n== Bar\n'));
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from('[[bar]]\nAnchor target.\n'));
    const before = await read('/book.adoc');
    const result = await useCase.execute(editorId, projectId, {
      symbolKind: 'anchor',
      oldName: 'foo',
      newName: 'bar',
      definitionAlreadyRenamed: true,
      renamedDefinitionIsSection: true,
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(await read('/book.adoc')).toBe(before); // nothing rewritten

    // The same shape for a retyped ANCHOR (renamedDefinitionIsSection defaults false) has a baseline of
    // 1 — the author's own anchor — so a single other definition is expected, not a collision.
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from('[[bar]]\n\n<<foo>> and here.\n'));
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from('No references.\n'));
    const anchorResult = await useCase.execute(editorId, projectId, {
      symbolKind: 'anchor',
      oldName: 'foo',
      newName: 'bar',
      definitionAlreadyRenamed: true,
    });
    expect(anchorResult.success).toBe(true);
  });

  it('with definitionAlreadyRenamed, blocks when a SECOND new-name definition exists even though the old name is gone', async () => {
    // The old name is defined nowhere (the author already retyped it), but two `:revision:`
    // definitions now exist across the project — a genuine collision (e.g. one raced in after the
    // client's check). The server must reject it independently rather than trusting the flag.
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from(':revision: 1\n\n{edition}\n'));
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from(':revision: 2\n'));
    const before = await read('/book.adoc');
    const result = await useCase.execute(editorId, projectId, {
      symbolKind: 'attribute',
      oldName: 'edition',
      newName: 'revision',
      definitionAlreadyRenamed: true,
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
    expect(await read('/book.adoc')).toBe(before); // nothing rewritten
  });
});

// Collab-safety: a file open for live collaborative editing must be rewritten through
// the Yjs source of truth (CollaborativeContentEditor), not the file store — otherwise the rename is
// invisible to the editor and clobbered by the next writeback. A file that is NOT open keeps the
// direct file-store write. Mirrors the file-rename rewrite's collab routing.
describe('RenameSymbolUseCase — collaborative source of truth', () => {
  // book.adoc is OPEN (has a collaborative Document); chapter.adoc is CLOSED. Both reference {edition}.
  const BOOK_ATTR = ':edition: 2\n\nThis is the {edition} edition.\n\ninclude::chapter.adoc[]\n';
  const CHAPTER_ATTR = 'Back in the {edition} edition.\n';
  const bookYjs = YjsStateId.create('11111111-e29b-41d4-a716-446655440111');

  let memberRepo: InMemoryProjectMemberRepository;
  let fileNodeRepo: InMemoryFileNodeRepository;
  let fileStore: InMemoryProjectFileStore;
  let auditRepo: InMemoryAuditLogRepository;
  let documentRepo: InMemoryDocumentRepository;
  let editor: InMemoryCollaborativeContentEditor;
  let useCase: RenameSymbolUseCase;

  const read = async (path: string): Promise<string> =>
    (await fileStore.read(projectId, FilePath.create(path)))!.toString('utf8');

  async function giveBookACollaborativeDocument(): Promise<void> {
    await documentRepo.save(
      new Document(
        DocumentId.create('22222222-e29b-41d4-a716-446655440222'),
        bookId,
        ContentId.create('33333333-e29b-41d4-a716-446655440333'),
        bookYjs,
        MimeType.create('text/asciidoc'),
      ),
    );
    editor.texts.set(bookYjs.value, await read('/book.adoc'));
  }

  const rename = (oldName: string, newName: string, symbolKind: 'attribute' | 'anchor' = 'attribute') =>
    useCase.execute(editorId, projectId, { symbolKind, oldName, newName });

  const openBook = async (content: string) => {
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from(content));
    await giveBookACollaborativeDocument();
  };

  beforeEach(async () => {
    memberRepo = new InMemoryProjectMemberRepository();
    fileNodeRepo = new InMemoryFileNodeRepository();
    fileStore = new InMemoryProjectFileStore();
    auditRepo = new InMemoryAuditLogRepository();
    documentRepo = new InMemoryDocumentRepository();
    editor = new InMemoryCollaborativeContentEditor();
    useCase = new RenameSymbolUseCase(memberRepo, fileNodeRepo, fileStore, auditRepo, undefined, documentRepo, editor);

    await fileNodeRepo.save(new FileNode(rootId, projectId, null, 'Root', FileNodeType.create('folder'), FilePath.create('/')));
    await fileNodeRepo.save(new FileNode(bookId, projectId, rootId, 'book.adoc', FileNodeType.create('file'), FilePath.create('/book.adoc')));
    await fileNodeRepo.save(new FileNode(chapterId, projectId, rootId, 'chapter.adoc', FileNodeType.create('file'), FilePath.create('/chapter.adoc')));
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from(BOOK_ATTR));
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from(CHAPTER_ATTR));
    await memberRepo.addMember(new ProjectMember(projectId, editorId, Role.create('editor'), new Date()));
  });

  it('routes an OPEN file through the collab editor and writes a CLOSED file directly', async () => {
    await giveBookACollaborativeDocument();

    const result = await useCase.execute(editorId, projectId, { symbolKind: 'attribute', oldName: 'edition', newName: 'revision' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.rewrittenFiles).toBe(2);
    expect(result.value.warnings).toEqual([]);

    // OPEN file (book.adoc): rewritten via the Yjs source of truth, file store left to the writeback.
    expect(editor.calls).toHaveLength(1);
    expect(editor.calls[0].yjsStateId).toBe(bookYjs.value);
    expect(editor.texts.get(bookYjs.value)).toBe(BOOK_ATTR.replaceAll('edition:', 'revision:').replace('{edition}', '{revision}'));
    expect(await read('/book.adoc')).toBe(BOOK_ATTR); // file store NOT written for the open file

    // CLOSED file (chapter.adoc): written straight to the file store.
    expect(await read('/chapter.adoc')).toContain('{revision} edition');
    expect(await read('/chapter.adoc')).not.toContain('{edition}');
  });

  it('renames in the include of a listing, not each {name} of the code in it', async () => {
    await openBook(':edition: 2\n\n----\ninclude::\\{edition}/{edition}/{edition}.rb[]\nputs "${edition}"\n----\n');
    await rename('edition', 'revision');
    expect(editor.texts.get(bookYjs.value)).toBe(
      ':revision: 2\n\n----\ninclude::\\{edition}/{revision}/{revision}.rb[]\nputs "${edition}"\n----\n',
    );
  });

  it('renames a default together with its condition, next to the plain entry its text contains', async () => {
    await openBook('ifdef::web[]\n:edition: 2\nendif::[]\nifndef::edition[:edition: 1]\n');
    await rename('edition', 'revision');
    expect(editor.texts.get(bookYjs.value)).toBe('ifdef::web[]\n:revision: 2\nendif::[]\nifndef::revision[:revision: 1]\n');
  });

  it('leaves the same text in a code sample and in a sentence alone', async () => {
    await openBook(':name: Ada\n\nHi {name}, urn:name:42 and `+{name}+`.\n\n----\nconst hi = `${name}`;\n:name: x\n----\n');
    const result = await rename('name', 'author');
    expect(result).toEqual({ success: true, value: { rewrittenFiles: 1, updatedReferences: 2, warnings: [] } });
    expect(editor.texts.get(bookYjs.value)).toBe(
      ':author: Ada\n\nHi {author}, urn:name:42 and `+{name}+`.\n\n----\nconst hi = `${name}`;\n:name: x\n----\n',
    );
  });

  it('leaves the same text of an anchor in a code sample alone, and renames both references on a line', async () => {
    await openBook('[[intro]]\nSee <<intro>> and <<intro>>.\n\n----\n[[intro]]\n<<intro>>\n----\n');
    await rename('intro', 'overview', 'anchor');
    expect(editor.texts.get(bookYjs.value)).toBe('[[overview]]\nSee <<overview>> and <<overview>>.\n\n----\n[[intro]]\n<<intro>>\n----\n');
  });

  it('finds the places again when someone types above them between the scan and the write', async () => {
    await openBook('Hi {name}.\n\n:name: Ada\n');
    editor.whileSending = (text, request) => (request < 3 ? `Line ${request} 🎉\n\n${text}` : text);
    const result = await rename('name', 'author');
    expect(editor.texts.get(bookYjs.value)).toBe('Line 2 🎉\n\nLine 1 🎉\n\nHi {author}.\n\n:author: Ada\n');
    expect(result).toEqual({ success: true, value: { rewrittenFiles: 1, updatedReferences: 2, warnings: [] } });
  });

  it('leaves what became a code sample between the scan and the write, and says so', async () => {
    await openBook(':name: Ada\n\nHi {name}.\n');
    editor.whileSending = (_text, request) => (request === 1 ? ':name: Ada\n\n----\nHi {name}.\n----\n' : _text);
    const result = await rename('name', 'author');
    expect(editor.texts.get(bookYjs.value)).toBe(':author: Ada\n\n----\nHi {name}.\n----\n');
    if (!result.success) throw result.error;
    expect(result.value.updatedReferences).toBe(1);
    expect(result.value.warnings).toEqual(['1 place in book.adoc could not be found again: someone changed the text meanwhile.']);
  });

  it('keeps up with someone who types on for a while, and finds what they typed', async () => {
    await openBook(':name: Ada\n\nHi {name} and {name}.\n');
    editor.whileSending = (text, request) => {
      if (request === 3) return text.replace(' and {name}', ' and {me}');
      return request < 5 ? `${text}{name}${request}\n`.replace('Hi', 'Hi,') : text;
    };
    const result = await rename('name', 'author');
    expect(editor.texts.get(bookYjs.value)).toBe(':author: Ada\n\nHi,,, {author} and {me}.\n{author}1\n{author}2\n{author}4\n');
    expect(result).toEqual({ success: true, value: { rewrittenFiles: 1, updatedReferences: 5, warnings: [] } });
  });

  it.each([
    ['a longer name', '{name-x}'],
    ['an escaped reference', String.raw`\{name}`],
    ['nothing', ''],
  ])('leaves a reference that became %s after the first few tries', async (_what, reference) => {
    await openBook(':name: Ada\n\nHi {name} and {name}.\n');
    editor.whileSending = (text, request) => (request < 5 ? `${request === 4 ? text.replace('Hi {name}', `Hi ${reference}`) : text}.` : text);
    await rename('name', 'author');
    expect(editor.texts.get(bookYjs.value)).toBe(`:author: Ada\n\nHi ${reference} and {author}.\n....`);
  });

  it('finds a place that someone moved, and leaves one that they put in a code sample', async () => {
    await openBook('Text.\n\nHi {name}.\n');
    editor.whileSending = (text, request) => {
      if (request === 3) return 'Hi {name}.\n\nText.\n';
      if (request === 4) return `{name}\n\n----\n${text}----\n`;
      return request < 3 ? `${text}.` : text;
    };
    await rename('name', 'author');
    expect(editor.texts.get(bookYjs.value)).toBe('{author}\n\n----\nHi {name}.\n\nText.\n----\n');
  });

  it.each([['a passthrough', '+++Hi {name}.+++'], ['a code sample', '----\nHi {name}.\n----']])('scans again when a text became %s after the first few tries', async (_what, now) => {
    await openBook(':name: Ada\n\nHi {name}.\n');
    editor.whileSending = (text, request) => {
      if (request === 4) return text.replace('Hi {name}.', now);
      return request < 4 ? `${text}.` : text;
    };
    await rename('name', 'author');
    expect(editor.texts.get(bookYjs.value)).toBe(`:author: Ada\n\n${now}\n...`);
  });

  it('renames in a document that never rests, but for a place that someone types in all the time', async () => {
    await openBook('Hi {name} and {name}.\n');
    editor.whileSending = (text) => `Oh. ${text.replace('and {', 'and {my-')}.`;
    const result = await rename('name', 'author');
    expect(editor.texts.get(bookYjs.value)).toMatch(/^(?:Oh\. )+Hi \{author\} and \{(?:my-)+name\}\.\n\.+$/);
    if (!result.success) throw result.error;
    expect(result.value).toEqual({
      rewrittenFiles: 1,
      updatedReferences: 1,
      warnings: ['1 place in book.adoc could not be found again: someone changed the text meanwhile.'],
    });
  });

  it('names a place that someone was typing in, also when others typed more of them', async () => {
    await openBook('{name} and {name}.\n');
    editor.whileSending = (text, request) => (request < 5 ? `${text}{name}\n` : text.replace('and {', 'and {my-'));
    const result = await rename('name', 'author');
    if (!result.success) throw result.error;
    expect(result.value.updatedReferences).toBe(5);
    expect(result.value.warnings).toEqual(['1 place in book.adoc was left unchanged: someone was typing there.']);
  });

  it('says in one sentence that places were typed in and others are gone', async () => {
    await openBook('{name}, {name} and {name}.\n');
    editor.whileSending = (text, request) => {
      if (request < 4) return `${text}.`;
      return request === 4 ? text.replace('{name}, ', '') : text.replace('and {', 'and {my-');
    };
    const result = await rename('name', 'author');
    if (!result.success) throw result.error;
    expect(result.value.updatedReferences).toBe(1);
    expect(result.value.warnings).toEqual(['2 places in book.adoc were left unchanged or could not be found again: someone was typing there.']);
  });

  it.each(['fetch failed', 'apply-edits failed with status 503'])('says in plain words that the collaboration server did not take the change (%s)', async (technical) => {
    await openBook('Hi {name}.\n');
    editor.deliveryError = new Error(technical);
    const result = await rename('name', 'author');
    if (!result.success) throw result.error;
    expect(result.value).toEqual({
      rewrittenFiles: 0,
      updatedReferences: 0,
      warnings: ['Could not rename in book.adoc: the collaboration server did not confirm the change, so check whether it was made.'],
    });
  });

  it('says so when someone was typing in every place', async () => {
    await openBook('Hi {name}.\n');
    editor.whileSending = (text, request) => (request < 5 ? `${text}.` : text.replace('{', '{my-'));
    const result = await rename('name', 'author');
    if (!result.success) throw result.error;
    expect(result.value.warnings).toEqual(['Could not rename in book.adoc: someone was typing in every place to rewrite.']);
  });

  it('stops at a file that could not be written, and leaves the definition so that the rename can be done again', async () => {
    const writeFile = fileStore.write.bind(fileStore);
    for (const [digit, name] of [['8', 'a.adoc'], ['9', 'b.adoc']]) {
      const path = FilePath.create(`/${name}`);
      await fileNodeRepo.save(new FileNode(FileNodeId.create(`dd0e8400-e29b-41d4-a716-44665544000${digit}`), projectId, rootId, name, FileNodeType.create('file'), path));
      await fileStore.write(projectId, path, Buffer.from('By {name}.\n'));
    }
    jest.spyOn(fileStore, 'write').mockImplementation(async (project, path, content) => {
      if (path.value === '/a.adoc') throw new Error('disk full');
      return writeFile(project, path, content);
    });
    await openBook(':name: Ada\n');
    await expect(rename('name', 'author')).rejects.toThrow('disk full');
    expect(await read('/b.adoc')).toBe('By {name}.\n');
    expect(editor.texts.get(bookYjs.value)).toBe(':name: Ada\n');
  });

  it('renames in what a closed file holds at the time of the write, not in what was scanned', async () => {
    const chapter = FilePath.create('/chapter.adoc');
    let reads = 0;
    const readFile = fileStore.read.bind(fileStore);
    jest.spyOn(fileStore, 'read').mockImplementation(async (project, path) => {
      // Someone saves the chapter after the scan has read it.
      if (path.value === '/chapter.adoc' && ++reads === 2) await fileStore.write(project, chapter, Buffer.from('New.\r\n\r\nThe {edition} edition.\r\n'));
      return readFile(project, path);
    });
    await rename('edition', 'revision');
    expect(await read('/chapter.adoc')).toBe('New.\r\n\r\nThe {revision} edition.\r\n');
  });

  it('keeps what someone saves while the write waits for its turn, and renames in that', async () => {
    const inPlace = fileNodeRepo.whileInPlace.bind(fileNodeRepo);
    let turns = 0;
    jest.spyOn(fileNodeRepo, 'whileInPlace').mockImplementation(async (id, work) => {
      if (id.equals(chapterId) && ++turns === 1) await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from('New. The {edition} edition.\n'));
      return inPlace(id, work);
    });
    await rename('edition', 'revision');
    expect(await read('/chapter.adoc')).toBe('New. The {revision} edition.\n');
  });

  it('follows a closed file that is renamed right before it is read again', async () => {
    const renamed = FilePath.create('/renamed.adoc');
    const readFile = fileStore.read.bind(fileStore);
    let reads = 0;
    jest.spyOn(fileStore, 'read').mockImplementation(async (project, path) => {
      if (path.value === '/chapter.adoc' && ++reads === 2) {
        await fileStore.move(project, path, renamed);
        await fileNodeRepo.save(new FileNode(chapterId, projectId, rootId, 'renamed.adoc', FileNodeType.create('file'), renamed));
      }
      return readFile(project, path);
    });
    await rename('edition', 'revision');
    expect(await read('/renamed.adoc')).toBe('Back in the {revision} edition.\n');
  });

  it('says a file is rewritten when it was written and only the database did not confirm it', async () => {
    const inPlace = fileNodeRepo.whileInPlace.bind(fileNodeRepo);
    jest.spyOn(fileNodeRepo, 'whileInPlace').mockImplementation(async (id, work) => {
      await inPlace(id, work);
      throw new Error('connection lost');
    });
    const result = await rename('edition', 'revision');
    if (!result.success) throw result.error;
    expect(result.value.warnings).toEqual([]);
    expect(await read('/chapter.adoc')).toBe('Back in the {revision} edition.\n');
  });

  it('does not bring back a closed file that is deleted between the scan and the write', async () => {
    let reads = 0;
    const readFile = fileStore.read.bind(fileStore);
    jest.spyOn(fileStore, 'read').mockImplementation(async (project, path) =>
      path.value === '/chapter.adoc' && ++reads === 2 ? null : readFile(project, path),
    );
    const write = jest.spyOn(fileStore, 'write');
    const result = await rename('edition', 'revision');
    expect(write.mock.calls.map(([, path]) => path.value)).toEqual(['/book.adoc']);
    if (!result.success) throw result.error;
    expect(result.value.warnings).toEqual(['Could not rename in chapter.adoc: the file is gone.']);
  });

  it('goes through the live document of a file that is opened between the scan and the write', async () => {
    await fileStore.write(projectId, FilePath.create('/chapter.adoc'), Buffer.from('Nothing.\n'));
    const findDocument = documentRepo.findByFileNodeId.bind(documentRepo);
    let lookups = 0;
    jest.spyOn(documentRepo, 'findByFileNodeId').mockImplementation(async (id) => {
      if (id.equals(bookId) && ++lookups === 2) await giveBookACollaborativeDocument();
      return findDocument(id);
    });
    await rename('edition', 'revision');
    expect(editor.texts.get(bookYjs.value)).toContain('the {revision} edition');
    expect(await read('/book.adoc')).toBe(BOOK_ATTR);
  });

  it('does not clobber the file store when the collab editor fails — warns instead', async () => {
    await giveBookACollaborativeDocument();
    editor.deliveryError = new Error('collab unreachable');

    const result = await useCase.execute(editorId, projectId, { symbolKind: 'attribute', oldName: 'edition', newName: 'revision' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    // Only the closed file was rewritten; the open file is warned about, not stale-written.
    expect(result.value.rewrittenFiles).toBe(1);
    expect(result.value.warnings.length).toBeGreaterThan(0);
    expect(await read('/book.adoc')).toBe(BOOK_ATTR); // unchanged — no stale write for the live Y.Text to overwrite
    expect(await read('/chapter.adoc')).toContain('{revision} edition');
  });

  it('does NOT report a phantom success when the collab editor applied zero occurrences (live diverged)', async () => {
    // The scanned content had the symbol, but by apply time the live text no longer does (a concurrent
    // edit, or a stale-read fallback). That file must be warned about, not counted as rewritten.
    await giveBookACollaborativeDocument();
    editor.texts.set(bookYjs.value, 'Nothing to rename.\n');

    const result = await useCase.execute(editorId, projectId, { symbolKind: 'attribute', oldName: 'edition', newName: 'revision' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    // Only the CLOSED file (chapter.adoc, direct file-store write) is counted; the open file's
    // zero-applied collab write is surfaced as a warning, not a success.
    expect(result.value.rewrittenFiles).toBe(1);
    expect(result.value.warnings.length).toBeGreaterThan(0);
    expect(result.value.warnings.some((w) => w.includes('book.adoc'))).toBe(true);
  });

  it('reports the number of places changed in the live text, not the number scanned', async () => {
    await giveBookACollaborativeDocument();
    // The saved file the scan falls back on is older than the live text.
    editor.texts.set(bookYjs.value, `${BOOK_ATTR}\n{edition} {edition} {edition}\n`);

    const result = await rename('edition', 'revision');
    if (!result.success) throw result.error;
    // book.adoc (5 live places) + chapter.adoc (1 in the file store) = 6.
    expect(result.value.updatedReferences).toBe(6);
  });

  it('scans LIVE content so it can rename a symbol that is not yet saved to the file store', async () => {
    // The folder2 bug: the file store is STALE (no :live: attribute), but the live editor has it.
    // With a reader wired, the scan must read live content and rename through the collab editor.
    await giveBookACollaborativeDocument();
    await fileStore.write(projectId, FilePath.create('/book.adoc'), Buffer.from('= Book\n\nstale file store, no attribute.\n'));
    editor.texts.set(bookYjs.value, '= Book\n\n:live: 1\n\nUses {live}.\n');
    const liveUseCase = new RenameSymbolUseCase(
      memberRepo, fileNodeRepo, fileStore, auditRepo, undefined, documentRepo, editor, editor,
    );

    const result = await liveUseCase.execute(editorId, projectId, { symbolKind: 'attribute', oldName: 'live', newName: 'fresh' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.rewrittenFiles).toBe(1);
    // The rename was routed through the collab editor, with places found in LIVE content.
    expect(editor.calls).toHaveLength(1);
    expect(editor.calls[0].yjsStateId).toBe(bookYjs.value);
    expect(editor.texts.get(bookYjs.value)).toBe('= Book\n\n:fresh: 1\n\nUses {fresh}.\n');
  });

  it('without collaborative deps, writes the file store as before', async () => {
    await giveBookACollaborativeDocument();
    const plainUseCase = new RenameSymbolUseCase(memberRepo, fileNodeRepo, fileStore, auditRepo);

    const result = await plainUseCase.execute(editorId, projectId, { symbolKind: 'attribute', oldName: 'edition', newName: 'revision' });
    expect(result.success).toBe(true);
    expect(editor.calls).toHaveLength(0);
    expect(await read('/book.adoc')).toContain(':revision: 2');
    expect(await read('/book.adoc')).toContain('{revision} edition');
  });
});
