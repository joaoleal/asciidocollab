import { ReviewComment } from '../../src/entities/review-comment';
import { ReviewCommentId } from '../../src/value-objects/ids/review-comment-id';
import { ProjectId } from '../../src/value-objects/ids/project-id';
import { DocumentId } from '../../src/value-objects/ids/document-id';
import { UserId } from '../../src/value-objects/ids/user-id';
import { AgentGrantId } from '../../src/value-objects/ids/agent-grant-id';
import { ReviewAnchor } from '../../src/value-objects/review/review-anchor';
import { ReviewOperationInvalidError } from '../../src/errors/review/review-operation-invalid';
import { Timestamps } from '../../src/value-objects/common/timestamps';
import { FileNodeId } from '../../src/value-objects/ids/file-node-id';
import type { SuggestionDetails } from '../../src/value-objects/review/suggestion-details';

const PROJECT = ProjectId.create('11111111-1111-4111-8111-111111111111');
const DOCUMENT = DocumentId.create('22222222-2222-4222-8222-222222222222');
const ROOT = ReviewCommentId.create('33333333-3333-4333-8333-333333333333');
const REPLY = ReviewCommentId.create('44444444-4444-4444-8444-444444444444');
const AUTHOR = UserId.create('55555555-5555-4555-8555-555555555555');
const ASSIGNEE = UserId.create('66666666-6666-4666-8666-666666666666');
const RESOLVER = UserId.create('77777777-7777-4777-8777-777777777777');

function anchor(): ReviewAnchor {
  return new ReviewAnchor(null, { prefix: 'a ', exact: 'passage', suffix: ' b' }, 3, null, 'located');
}

function rootComment(): ReviewComment {
  return new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'comment', 'hello', AUTHOR, null, null, null, null, null, anchor());
}

function rootTask(): ReviewComment {
  return new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'task', 'do it', AUTHOR, 'open', null, null, null, null, anchor());
}

describe('ReviewComment invariants', () => {
  test('rejects an empty body', () => {
    expect(() => new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'comment', '   ', AUTHOR)).toThrow();
  });

  test('a reply must not carry anchor/status/assignee/dueDate and must be a comment', () => {
    expect(() => new ReviewComment(REPLY, PROJECT, DOCUMENT, ROOT, 'comment', 'r', AUTHOR, null, null, null, null, null, anchor())).toThrow();
    expect(() => new ReviewComment(REPLY, PROJECT, DOCUMENT, ROOT, 'task', 'r', AUTHOR, 'open')).toThrow();
    const reply = new ReviewComment(REPLY, PROJECT, DOCUMENT, ROOT, 'comment', 'r', AUTHOR);
    expect(reply.isReply()).toBe(true);
    expect(reply.anchor).toBeNull();
  });

  test('a reply loses its document with its thread, while a comment or task always has one', () => {
    const orphaned = new ReviewComment(REPLY, PROJECT, null, ROOT, 'comment', 'r', AUTHOR);
    expect(orphaned.documentId).toBeNull();
    expect(() => new ReviewComment(ROOT, PROJECT, null, null, 'comment', 'c', AUTHOR)).toThrow('a comment or task must have a document');
    expect(() => new ReviewComment(ROOT, PROJECT, null, null, 'task', 't', AUTHOR, 'open')).toThrow('a comment or task must have a document');
  });

  test('a comment must not carry task fields; a task must carry a status', () => {
    expect(() => new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'comment', 'c', AUTHOR, 'open')).toThrow();
    expect(() => new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'task', 't', AUTHOR, null)).toThrow();
  });
});

describe('ReviewComment kind transitions', () => {
  test('convert comment → task defaults status to open, then back clears task fields', () => {
    const item = rootComment();
    item.convertToTask();
    expect(item.isTask()).toBe(true);
    expect(item.status).toBe('open');
    item.assign(ASSIGNEE, new Date('2026-07-20'));
    item.convertToComment();
    expect(item.isComment()).toBe(true);
    expect(item.status).toBeNull();
    expect(item.assigneeId).toBeNull();
    expect(item.dueDate).toBeNull();
  });

  test('a reply cannot become a task', () => {
    const reply = new ReviewComment(REPLY, PROJECT, DOCUMENT, ROOT, 'comment', 'r', AUTHOR);
    expect(() => reply.convertToTask()).toThrow(ReviewOperationInvalidError);
  });

  test('converting a resolved comment to a task clears the stale resolution stamp', () => {
    const item = rootComment();
    item.resolveAsComment(RESOLVER);
    expect(item.isResolved()).toBe(true);
    item.convertToTask();
    // An open task must never carry a resolution stamp, or it vanishes from the default list.
    expect(item.status).toBe('open');
    expect(item.isResolved()).toBe(false);
    expect(item.resolvedAt).toBeNull();
    expect(item.resolvedById).toBeNull();
  });
});

describe('ReviewComment resolution (single stamp writer)', () => {
  test('task resolves via status and clears on reopen', () => {
    const item = rootTask();
    item.setStatus('resolved', RESOLVER);
    expect(item.isResolved()).toBe(true);
    expect(item.resolvedById?.equals(RESOLVER)).toBe(true);
    item.setStatus('open', RESOLVER);
    expect(item.isResolved()).toBe(false);
    expect(item.resolvedAt).toBeNull();
  });

  test('comment resolves via resolveAsComment and is idempotent', () => {
    const item = rootComment();
    item.resolveAsComment(RESOLVER);
    const firstStamp = item.resolvedAt;
    item.resolveAsComment(RESOLVER);
    expect(item.resolvedAt).toEqual(firstStamp);
  });

  test('resolveAsComment rejects a task; setStatus rejects a comment', () => {
    expect(() => rootTask().resolveAsComment(RESOLVER)).toThrow(ReviewOperationInvalidError);
    expect(() => rootComment().setStatus('resolved', RESOLVER)).toThrow(ReviewOperationInvalidError);
  });
});

describe('ReviewComment anchor transitions', () => {
  test('degrade located → section → detached, then manual reanchor → located', () => {
    const item = rootComment();
    expect(item.anchor?.state).toBe('located');
    item.degradeToSection('intro/overview');
    expect(item.anchor?.state).toBe('section');
    expect(item.anchor?.sectionId).toBe('intro/overview');
    item.detachAnchor();
    expect(item.anchor?.state).toBe('detached');
    item.reanchor(new ReviewAnchor(null, { prefix: '', exact: 'x', suffix: '' }, 1, null, 'detached'));
    expect(item.anchor?.state).toBe('located');
  });

  test('a reply cannot be reanchored', () => {
    const reply = new ReviewComment(REPLY, PROJECT, DOCUMENT, ROOT, 'comment', 'r', AUTHOR);
    expect(() => reply.reanchor(anchor())).toThrow(ReviewOperationInvalidError);
  });
});

describe('ReviewComment.refreshAnchorLineHint', () => {
  test('replaces the hint and reports the change, leaving every other anchor field alone', () => {
    const item = rootComment();
    item.degradeToSection('intro/overview');

    expect(item.refreshAnchorLineHint(42)).toBe(true);

    expect(item.anchor?.lineHint).toBe(42);
    // A re-measurement says nothing about whether the passage still resolves.
    expect(item.anchor?.state).toBe('section');
    expect(item.anchor?.sectionId).toBe('intro/overview');
    expect(item.anchor?.quote?.exact).toBe('passage');
  });

  test('reports no change (and stays untouched) when the hint already matches', () => {
    const item = rootComment();
    const before = item.anchor;

    expect(item.refreshAnchorLineHint(3)).toBe(false);

    expect(item.anchor).toBe(before);
    expect(item.anchor?.lineHint).toBe(3);
  });

  test('does NOT touch updatedAt — a derived re-measurement is not a user edit', async () => {
    const item = rootComment();
    const updatedAt = item.updatedAt.getTime();
    // Guarantee a distinguishable clock tick, so an accidental `_touch()` cannot pass unnoticed.
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(item.refreshAnchorLineHint(99)).toBe(true);

    expect(item.updatedAt.getTime()).toBe(updatedAt);
  });

  test('throws for an item with no anchor', () => {
    const reply = new ReviewComment(REPLY, PROJECT, DOCUMENT, ROOT, 'comment', 'r', AUTHOR);
    expect(() => reply.refreshAnchorLineHint(1)).toThrow(ReviewOperationInvalidError);
  });
});

describe('ReviewComment structural rejections', () => {
  test('a reply is rejected for each task field it carries', () => {
    expect(
      () => new ReviewComment(REPLY, PROJECT, DOCUMENT, ROOT, 'comment', 'r', AUTHOR, 'open'),
    ).toThrow('a reply must not carry a status');
    expect(
      () => new ReviewComment(REPLY, PROJECT, DOCUMENT, ROOT, 'comment', 'r', AUTHOR, null, ASSIGNEE),
    ).toThrow('a reply must not carry an assignee');
    expect(
      () =>
        new ReviewComment(
          REPLY, PROJECT, DOCUMENT, ROOT, 'comment', 'r', AUTHOR, null, null, new Date('2026-07-20'),
        ),
    ).toThrow('a reply must not carry a due date');
  });

  test('a root comment is rejected for each task field it carries', () => {
    expect(
      () => new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'comment', 'c', AUTHOR, null, ASSIGNEE),
    ).toThrow('a comment must not carry an assignee');
    expect(
      () =>
        new ReviewComment(
          ROOT, PROJECT, DOCUMENT, null, 'comment', 'c', AUTHOR, null, null, new Date('2026-07-20'),
        ),
    ).toThrow('a comment must not carry a due date');
  });

  test('a resolver without a resolution timestamp is rejected', () => {
    expect(
      () =>
        new ReviewComment(
          ROOT, PROJECT, DOCUMENT, null, 'comment', 'c', AUTHOR, null, null, null, null, RESOLVER,
        ),
    ).toThrow('resolvedById requires resolvedAt');
  });

  test('a stored resolution stamp is accepted when both halves are present', () => {
    const resolvedAt = new Date('2026-07-01T09:00:00.000Z');
    const item = new ReviewComment(
      ROOT, PROJECT, DOCUMENT, null, 'comment', 'c', AUTHOR, null, null, null, resolvedAt, RESOLVER,
    );

    expect(item.isResolved()).toBe(true);
    expect(item.resolvedAt).toEqual(resolvedAt);
    expect(item.resolvedById?.equals(RESOLVER)).toBe(true);
  });
});

describe('ReviewComment timestamps', () => {
  test('hands out a defensive copy of the creation date', () => {
    const item = rootComment();

    const first = item.createdAt;
    expect(first).toBeInstanceOf(Date);
    const originalTime = first.getTime();
    first.setFullYear(1999);

    expect(item.createdAt.getTime()).toBe(originalTime);
  });
  test('gives every change a later version, even two in one millisecond or after a clock step back', () => {
    const future = new Date(Date.now() + 60_000);
    const item = new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'task', 'body', AUTHOR, 'open', null, null, null, null, null, new Timestamps(future, future));
    item.editBody('one');
    const first = item.updatedAt.getTime();
    item.editBody('two');
    expect([first > future.getTime(), item.updatedAt.getTime() > first]).toEqual([true, true]);
  });

  test('remembers the version and line hint it was built with, whatever changes after', () => {
    const at = new Date('2026-12-01T10:00:00.000Z');
    const anchor = new ReviewAnchor(null, { prefix: '', exact: 'p', suffix: '' }, 4, null, 'located');
    const item = new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'comment', 'body', AUTHOR, null, null, null, null, null, anchor, new Timestamps(at, at));
    item.refreshAnchorLineHint(9);
    item.editBody('changed');
    expect(item.loaded).toEqual({ updatedAt: at, lineHint: 4 });
  });
});

describe('ReviewComment operations rejected on the wrong kind', () => {
  test('editBody rejects a blank body and leaves the original text', () => {
    const item = rootComment();

    expect(() => item.editBody('   ')).toThrow('review body must be non-empty');
    expect(item.body).toBe('hello');
  });

  test('a plain comment cannot be converted to a comment', () => {
    expect(() => rootComment().convertToComment()).toThrow(ReviewOperationInvalidError);
  });

  test('a plain comment cannot be assigned', () => {
    expect(() => rootComment().assign(ASSIGNEE, null)).toThrow(ReviewOperationInvalidError);
  });

  test('a task cannot be reopened through the comment path', () => {
    expect(() => rootTask().reopenAsComment()).toThrow(ReviewOperationInvalidError);
  });

  test('reopening an already-open comment thread is a no-op', () => {
    const item = rootComment();

    item.reopenAsComment();

    expect(item.isResolved()).toBe(false);
  });

  test('reopening a resolved comment thread clears its stamp', () => {
    const item = rootComment();
    item.resolveAsComment(RESOLVER);

    item.reopenAsComment();

    expect(item.isResolved()).toBe(false);
    expect(item.resolvedById).toBeNull();
  });
});

describe('ReviewComment anchor operations without an anchor', () => {
  test('degrading to a section requires an anchor', () => {
    const reply = new ReviewComment(REPLY, PROJECT, DOCUMENT, ROOT, 'comment', 'r', AUTHOR);
    expect(() => reply.degradeToSection('intro')).toThrow(ReviewOperationInvalidError);
  });

  test('detaching requires an anchor', () => {
    const reply = new ReviewComment(REPLY, PROJECT, DOCUMENT, ROOT, 'comment', 'r', AUTHOR);
    expect(() => reply.detachAnchor()).toThrow(ReviewOperationInvalidError);
  });
});

function rootSuggestion(): ReviewComment {
  return new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'suggestion', 'tighter wording', AUTHOR, null, null, null, null, null, anchor(), new Timestamps(), change());
}

function change(overrides: Partial<SuggestionDetails> = {}): SuggestionDetails {
  return {
    operation: 'REPLACE',
    text: 'new',
    assetId: null,
    targetPath: null,
    targetFileNodeId: null,
    baseAssetSha256: null,
    outcome: 'OPEN',
    rejectReason: null,
    proposalId: null,
    grantId: null,
    answersThreadId: null,
    requestedById: null,
    ...overrides,
  };
}

function suggestionWith(
  overrides: Partial<SuggestionDetails>,
  where: ReviewAnchor | null = anchor(),
  documentId: DocumentId | null = DOCUMENT,
  body = '',
): ReviewComment {
  return new ReviewComment(
    ROOT, PROJECT, documentId, null, 'suggestion', body, AUTHOR, null, null, null, null, null, where, new Timestamps(), change(overrides),
  );
}

/** A staged file a binary suggestion brings. */
const STAGED = '550e8400-e29b-41d4-a716-446655440078';

const between = new ReviewAnchor(null, { prefix: 'a', exact: '', suffix: 'b' }, 1, null);

describe('ReviewComment suggestions', () => {
  test('a suggestion is a root item with no status, assignee, due date or resolution', () => {
    const item = rootSuggestion();
    expect(item.isSuggestion()).toBe(true);
    expect(item.isTask()).toBe(false);
    expect(item.isComment()).toBe(false);
    expect(() => new ReviewComment(REPLY, PROJECT, DOCUMENT, ROOT, 'suggestion', 's', AUTHOR)).toThrow();
    expect(() => new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'suggestion', 's', AUTHOR, 'open')).toThrow();
    expect(() => new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'suggestion', 's', AUTHOR, null, ASSIGNEE)).toThrow();
    expect(
      () => new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'suggestion', 's', AUTHOR, null, null, new Date('2026-07-20')),
    ).toThrow();
    expect(
      () => new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'suggestion', 's', AUTHOR, null, null, null, new Date(), RESOLVER),
    ).toThrow();
  });

  test('a suggestion is never converted, assigned, resolved or reopened', () => {
    const item = rootSuggestion();
    expect(() => item.convertToTask()).toThrow(ReviewOperationInvalidError);
    expect(() => item.convertToComment()).toThrow(ReviewOperationInvalidError);
    expect(() => item.assign(ASSIGNEE, null)).toThrow(ReviewOperationInvalidError);
    expect(() => item.setStatus('resolved', RESOLVER)).toThrow(ReviewOperationInvalidError);
    expect(() => item.resolveAsComment(RESOLVER)).toThrow(ReviewOperationInvalidError);
    expect(() => item.reopenAsComment()).toThrow(ReviewOperationInvalidError);
    expect(item.kind).toBe('suggestion');
    expect(item.isResolved()).toBe(false);
  });

  test('a suggestion always carries its change, and nothing else does', () => {
    expect(() => new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'suggestion', 's', AUTHOR, null, null, null, null, null, anchor())).toThrow(/change/);
    expect(
      () => new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'comment', 's', AUTHOR, null, null, null, null, null, anchor(), new Timestamps(), change()),
    ).toThrow(/only a suggestion/);
    expect(suggestionWith({}).body).toBe('');
  });

  test('a replacement and a deletion are anchored to the text they remove, an insertion between two characters', () => {
    expect(suggestionWith({ operation: 'DELETE', text: null }).suggestion?.operation).toBe('DELETE');
    expect(suggestionWith({ operation: 'INSERT' }, between).suggestion?.text).toBe('new');
    expect(() => suggestionWith({}, between)).toThrow(/anchored/);
    expect(() => suggestionWith({ operation: 'DELETE', text: null }, between)).toThrow(/anchored/);
    expect(() => suggestionWith({ operation: 'INSERT' })).toThrow(/anchored/);
    expect(() => suggestionWith({}, null)).toThrow(/anchor/);
    expect(() => suggestionWith({ operation: 'DELETE' })).toThrow(/no text/);
    expect(() => suggestionWith({ text: null })).toThrow(/carries its text/);
    expect(() => suggestionWith({ operation: 'INSERT', text: null }, between)).toThrow(/carries its text/);
  });

  test('a suggestion about a whole file names its target and has neither document nor anchor', () => {
    const target = FileNodeId.create('550e8400-e29b-41d4-a716-446655440077');
    expect(suggestionWith({ operation: 'CREATE_FILE', targetPath: 'a.adoc' }, null, null).suggestion?.targetPath).toBe('a.adoc');
    expect(suggestionWith({ operation: 'ADD_BINARY', text: null, targetPath: 'a.png', assetId: STAGED }, null, null).outcome).toBe('OPEN');
    expect(suggestionWith({ operation: 'REPLACE_BINARY', text: null, targetFileNodeId: target, assetId: STAGED }, null, null).outcome).toBe('OPEN');
    expect(suggestionWith({ operation: 'REPLACE_BINARY', text: null, assetId: STAGED }, null, null).outcome).toBe('OUTDATED');
    expect(() => suggestionWith({ operation: 'CREATE_FILE' }, null, null)).toThrow(/target path/);
    expect(() => suggestionWith({ operation: 'CREATE_FILE', text: null, targetPath: 'a.adoc' }, null, null)).toThrow(/text/);
    expect(() => suggestionWith({ operation: 'ADD_BINARY', targetPath: 'a.png' }, null, null)).toThrow(/no text/);
    expect(() => suggestionWith({ operation: 'REPLACE_BINARY', text: null, targetPath: 'x' }, null, null)).toThrow(/not a path/);
    expect(() => suggestionWith({ operation: 'CREATE_FILE', targetPath: 'a.adoc' }, anchor(), null)).toThrow(/no anchor/);
    expect(() => suggestionWith({ operation: 'CREATE_FILE', targetPath: 'a.adoc' }, null)).toThrow(/no document/);
  });

  test('a binary suggestion whose staged file is gone is outdated, since there is nothing left to accept', () => {
    const target = FileNodeId.create('550e8400-e29b-41d4-a716-446655440077');
    expect(suggestionWith({ operation: 'ADD_BINARY', text: null, targetPath: 'a.png', assetId: null }, null, null).outcome).toBe('OUTDATED');
    expect(suggestionWith({ operation: 'REPLACE_BINARY', text: null, targetFileNodeId: target, assetId: null }, null, null).outcome).toBe('OUTDATED');
    expect(suggestionWith({ operation: 'CREATE_FILE', targetPath: 'a.adoc', assetId: null }, null, null).outcome).toBe('OPEN');
  });

  test('a text suggestion whose file was deleted is outdated; a root comment always has a document', () => {
    expect(suggestionWith({}, anchor(), null).outcome).toBe('OUTDATED');
    expect(() => new ReviewComment(ROOT, PROJECT, null, null, 'comment', 'c', AUTHOR)).toThrow(/document/);
    expect(new ReviewComment(REPLY, PROJECT, null, ROOT, 'comment', 'c', AUTHOR).documentId).toBeNull();
  });

  test('a comment is attached to a real passage', () => {
    expect(() => new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'comment', 'c', AUTHOR, null, null, null, null, null, between)).toThrow(/exact/);
    expect(() => rootComment().reanchor(between)).toThrow(/exact/);
  });

  test('refuses text over 256 KiB, counted in bytes, and an overlong reject reason', () => {
    expect(suggestionWith({ text: 'a'.repeat(256 * 1024) }).suggestion?.text).toHaveLength(256 * 1024);
    expect(() => suggestionWith({ text: 'é'.repeat(128 * 1024 + 1) })).toThrow(/256 KiB/);
    expect(suggestionWith({ rejectReason: 'r'.repeat(1000) }).suggestion?.rejectReason).toHaveLength(1000);
    expect(() => suggestionWith({ rejectReason: 'r'.repeat(1001) })).toThrow(/1000/);
  });

  test('goes from open to accepting to outdated, each step a new version', () => {
    const item = suggestionWith({});
    const claimed = new Date('2030-01-01T00:00:00Z');
    item.startAccepting(claimed);
    expect(item.outcome).toBe('ACCEPTING');
    expect(item.updatedAt).toEqual(claimed);
    expect(() => item.startAccepting(claimed)).toThrow(ReviewOperationInvalidError);
    const failed = new Date('2030-01-01T00:01:00Z');
    item.markOutdated(failed);
    expect(item.outcome).toBe('OUTDATED');
    expect(item.updatedAt).toEqual(failed);
    item.markOutdated(new Date('2030-01-02T00:00:00Z'));
    expect(item.updatedAt).toEqual(failed);
    expect(() => item.startAccepting(claimed)).toThrow(ReviewOperationInvalidError);
    expect(() => rootComment().startAccepting(claimed)).toThrow(ReviewOperationInvalidError);
    expect(() => rootComment().markOutdated(claimed)).toThrow(ReviewOperationInvalidError);
    expect(rootComment().outcome).toBeNull();
  });

  test('a version never predates the suggestion, whatever the clock of the server says', () => {
    const item = suggestionWith({});
    item.startAccepting(new Date('2020-01-01T00:00:00Z'));
    expect(item.updatedAt).toEqual(item.createdAt);
  });

  test('is neither edited nor moved to other text', () => {
    expect(() => suggestionWith({}).editBody('other')).toThrow(ReviewOperationInvalidError);
    expect(() => suggestionWith({}).reanchor(anchor())).toThrow(ReviewOperationInvalidError);
  });
});

describe('ReviewComment and agents', () => {
  const GRANT = AgentGrantId.create('99999999-9999-4999-8999-999999999999');
  const build = (parentId: ReviewCommentId | null, kind: 'comment' | 'task', assignee: UserId | null, assigneeGrant: AgentGrantId | null, authorGrant: AgentGrantId | null) =>
    new ReviewComment(ROOT, PROJECT, DOCUMENT, parentId, kind, 'b', AUTHOR, kind === 'task' ? 'open' : null, assignee, null, null, null, parentId === null ? anchor() : null, new Timestamps(), null, assigneeGrant, authorGrant);

  test('a task is assigned to a member or to an agent, and reassigning replaces either', () => {
    const task = rootTask();
    task.assign(null, null, GRANT);
    expect([task.assigneeId, task.assigneeGrantId]).toEqual([null, GRANT]);
    task.assign(ASSIGNEE, null);
    expect([task.assigneeId, task.assigneeGrantId]).toEqual([ASSIGNEE, null]);
    task.assign(null, null, GRANT);
    task.convertToComment();
    expect(task.assigneeGrantId).toBeNull();
  });

  test('a task has at most one assignee', () => {
    expect(() => rootTask().assign(ASSIGNEE, null, GRANT)).toThrow(ReviewOperationInvalidError);
    expect(() => build(null, 'task', ASSIGNEE, GRANT, null)).toThrow('one assignee');
  });

  test('only a task is assigned to an agent', () => {
    expect(() => build(null, 'comment', null, GRANT, null)).toThrow('assignee');
    expect(() => build(ROOT, 'comment', null, GRANT, null)).toThrow('assignee');
  });

  test('an agent writes replies, never comments or tasks, and nobody edits what it wrote', () => {
    const reply = build(ROOT, 'comment', null, null, GRANT);
    expect(reply.authorGrantId).toBe(GRANT);
    expect(() => reply.editBody('other words')).toThrow(ReviewOperationInvalidError);
    expect(() => build(null, 'comment', null, null, GRANT)).toThrow('reply');
    expect(() => build(null, 'task', null, null, GRANT)).toThrow('reply');
  });
});
