import { AssignTaskUseCase } from '../../../src/use-cases/review/assign-task';
import { ConvertToTaskUseCase } from '../../../src/use-cases/review/convert-to-task';
import { EditReviewItemUseCase } from '../../../src/use-cases/review/edit-review-item';
import { ReanchorReviewItemUseCase } from '../../../src/use-cases/review/reanchor-review-item';
import { ResolveReviewItemUseCase } from '../../../src/use-cases/review/resolve-review-item';
import { SetTaskStatusUseCase } from '../../../src/use-cases/review/set-task-status';
import { REVIEW_ITEM_CHANGE_ATTEMPTS } from '../../../src/use-cases/review/change-review-item';
import { InMemoryReviewCommentRepository } from '../../ports/review/in-memory-review-comment.repository';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { ProjectMember } from '../../../src/entities/project-member';
import { ReviewComment } from '../../../src/entities/review-comment';
import { Role } from '../../../src/value-objects/identity/role';
import { ReviewCommentId } from '../../../src/value-objects/ids/review-comment-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { DocumentId } from '../../../src/value-objects/ids/document-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { ReviewAnchor } from '../../../src/value-objects/review/review-anchor';
import { ReviewItemChangedError } from '../../../src/errors/review/review-item-changed';
import { ReviewItemNotFoundError } from '../../../src/errors/review/review-item-not-found';
import { addressesNobody } from './people-world';

const PROJECT = ProjectId.create('11111111-1111-4111-8111-111111111111');
const DOCUMENT = DocumentId.create('22222222-2222-4222-8222-222222222222');
const EDITOR = UserId.create('55555555-5555-4555-8555-555555555555');
const ASSIGNEE = UserId.create('77777777-7777-4777-8777-777777777777');
const ITEM = ReviewCommentId.create('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

/** The changes members make, each with what it leaves on the item. */
type Change = 'assign' | 'status' | 'edit' | 'reanchor' | 'resolve' | 'convert';

/** A store with one task or comment of the editor's, and each change as a member makes it. */
async function world(kind: 'task' | 'comment'): Promise<{ reviews: InMemoryReviewCommentRepository; run: (change: Change) => Promise<unknown> }> {
  const reviews = new InMemoryReviewCommentRepository();
  const members = new InMemoryProjectMemberRepository();
  const audit = new InMemoryAuditLogRepository();
  await members.addMember(new ProjectMember(PROJECT, EDITOR, Role.create('editor'), new Date()));
  await members.addMember(new ProjectMember(PROJECT, ASSIGNEE, Role.create('editor'), new Date()));
  const anchor = new ReviewAnchor(null, { prefix: 'a ', exact: 'passage', suffix: ' b' }, 3, null, 'located');
  await reviews.create(new ReviewComment(ITEM, PROJECT, DOCUMENT, null, kind, 'body', EDITOR, kind === 'task' ? 'open' : null, null, null, null, null, anchor));
  const moved = { relPos: null, quote: { prefix: '', exact: 'elsewhere', suffix: '' }, lineHint: 9, sectionId: null };
  const runs: Record<Change, () => Promise<unknown>> = {
    assign: () => new AssignTaskUseCase(reviews, members, audit, addressesNobody()).execute(EDITOR, PROJECT, ITEM, { assigneeId: ASSIGNEE.value }),
    status: () => new SetTaskStatusUseCase(reviews, members, audit).execute(EDITOR, PROJECT, ITEM, { status: 'in_progress' }),
    edit: () => new EditReviewItemUseCase(reviews, members, audit, addressesNobody()).execute(EDITOR, PROJECT, ITEM, { body: 'reworded' }),
    reanchor: () => new ReanchorReviewItemUseCase(reviews, members, audit).execute(EDITOR, PROJECT, ITEM, { anchor: moved }),
    resolve: () => new ResolveReviewItemUseCase(reviews, members, audit).execute(EDITOR, PROJECT, ITEM),
    convert: () => new ConvertToTaskUseCase(reviews, members, audit).execute(EDITOR, PROJECT, ITEM, { kind: 'task' }),
  };
  return { reviews, run: (change) => runs[change]() };
}

/** Runs `second` while `first` is between reading the item and storing its change. */
async function interleaved(reviews: InMemoryReviewCommentRepository, first: () => Promise<unknown>, second: () => Promise<unknown>): Promise<unknown[]> {
  const update = reviews.update.bind(reviews);
  let interleaving = true;
  let secondResult: unknown;
  reviews.update = async (item) => {
    if (interleaving) {
      interleaving = false;
      secondResult = await second();
    }
    return update(item);
  };
  const firstResult = await first();
  return [firstResult, secondResult];
}

/** What each change leaves on the item. */
function effectOf(change: Change, item: ReviewComment | null): unknown {
  const effects: Record<Change, unknown> = {
    assign: item?.assigneeId?.value,
    status: item?.status,
    edit: item?.body,
    reanchor: item?.anchor?.quote?.exact,
    resolve: item?.isResolved(),
    convert: item?.kind,
  };
  return effects[change];
}

const EXPECTED: Record<Change, unknown> = { assign: ASSIGNEE.value, status: 'in_progress', edit: 'reworded', reanchor: 'elsewhere', resolve: true, convert: 'task' };

const PAIRS: [kind: 'task' | 'comment', first: Change, second: Change][] = [
  ['task', 'assign', 'status'],
  ['task', 'status', 'assign'],
  ['task', 'edit', 'assign'],
  ['task', 'assign', 'edit'],
  ['task', 'reanchor', 'status'],
  ['task', 'status', 'reanchor'],
  ['comment', 'resolve', 'edit'],
  ['comment', 'edit', 'resolve'],
  ['comment', 'convert', 'edit'],
  ['comment', 'reanchor', 'resolve'],
];

describe('two members changing one review item at once', () => {
  test.each(PAIRS)('on a %s, %s keeps the %s made while it was under way', async (kind, first, second) => {
    const { reviews, run } = await world(kind);
    const results = await interleaved(reviews, () => run(first), () => run(second));
    expect(results).toMatchObject([{ success: true }, { success: true }]);
    const stored = await reviews.findById(PROJECT, ITEM);
    expect([effectOf(first, stored), effectOf(second, stored)]).toEqual([EXPECTED[first], EXPECTED[second]]);
  });

  test('gives up with a conflict when the item keeps changing', async () => {
    const { reviews, run } = await world('task');
    const update = reviews.update.bind(reviews);
    let tries = 0;
    reviews.update = async (item) => {
      tries += 1;
      const other = await reviews.findById(PROJECT, ITEM);
      if (other !== null) {
        other.editBody(`changed ${tries}`);
        await update(other);
      }
      return update(item);
    };
    const result = await run('status');
    expect(result).toMatchObject({ success: false, error: expect.any(ReviewItemChangedError) });
    expect(tries).toBe(REVIEW_ITEM_CHANGE_ATTEMPTS);
    const stored = await reviews.findById(PROJECT, ITEM);
    expect(stored?.status).toBe('open');
  });

  test('answers not found when the item is deleted meanwhile, and does not bring it back', async () => {
    const { reviews, run } = await world('task');
    await interleaved(reviews, () => run('status'), () => reviews.delete(PROJECT, ITEM)).then(([result]) =>
      expect(result).toMatchObject({ success: false, error: expect.any(ReviewItemNotFoundError) }),
    );
    expect(await reviews.findById(PROJECT, ITEM)).toBeNull();
  });
});
