import { AssignTaskUseCase } from '../../../src/use-cases/review/assign-task';
import { EditReviewItemUseCase } from '../../../src/use-cases/review/edit-review-item';
import { InMemoryReviewCommentRepository } from '../../ports/review/in-memory-review-comment.repository';
import { InMemoryProjectMemberRepository } from '../../ports/project/in-memory-project-member.repository';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { ReviewComment } from '../../../src/entities/review-comment';
import { ReviewAnchor } from '../../../src/value-objects/review/review-anchor';
import { ProjectMember } from '../../../src/entities/project-member';
import { Role } from '../../../src/value-objects/identity/role';
import { ReviewCommentId } from '../../../src/value-objects/ids/review-comment-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { DocumentId } from '../../../src/value-objects/ids/document-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { ReviewOperationInvalidError } from '../../../src/errors/review/review-operation-invalid';
import { PermissionDeniedError } from '../../../src/errors/common/permission-denied';
import { ValidationError } from '../../../src/errors/common/validation-error';
import { ReviewItemNotFoundError } from '../../../src/errors/review/review-item-not-found';
import { AUDIT_REVIEW_EDITED } from '../../../src/audit-actions';
import { GRANT, PROJECT as AGENT_PROJECT, USER } from '../agent/agent-read-world';
import { EDITOR, addressesNobody, peopleWorld } from './people-world';
import { REVIEW_BODY_MAX_LEN } from '../../../src/constants/review';

const PROJECT = ProjectId.create('11111111-1111-4111-8111-111111111111');
const DOCUMENT = DocumentId.create('22222222-2222-4222-8222-222222222222');
const ROOT = ReviewCommentId.create('33333333-3333-4333-8333-333333333333');
const MISSING = ReviewCommentId.create('44444444-4444-4444-8444-444444444444');
const AUTHOR = UserId.create('55555555-5555-4555-8555-555555555555');
const OTHER_EDITOR = UserId.create('66666666-6666-4666-8666-666666666666');
const VIEWER = UserId.create('77777777-7777-4777-8777-777777777777');

function anchor(): ReviewAnchor {
  return new ReviewAnchor(null, { prefix: '', exact: 'passage', suffix: '' }, 3, null, 'located');
}

function root(): ReviewComment {
  return new ReviewComment(ROOT, PROJECT, DOCUMENT, null, 'comment', 'original body', AUTHOR, null, null, null, null, null, anchor());
}

describe('EditReviewItemUseCase', () => {
  let reviewRepo: InMemoryReviewCommentRepository;
  let memberRepo: InMemoryProjectMemberRepository;
  let auditRepo: InMemoryAuditLogRepository;
  let useCase: EditReviewItemUseCase;

  beforeEach(async () => {
    reviewRepo = new InMemoryReviewCommentRepository();
    memberRepo = new InMemoryProjectMemberRepository();
    auditRepo = new InMemoryAuditLogRepository();
    useCase = new EditReviewItemUseCase(reviewRepo, memberRepo, auditRepo, addressesNobody());
    await memberRepo.addMember(new ProjectMember(PROJECT, AUTHOR, Role.create('editor'), new Date()));
    await memberRepo.addMember(new ProjectMember(PROJECT, OTHER_EDITOR, Role.create('editor'), new Date()));
    await memberRepo.addMember(new ProjectMember(PROJECT, VIEWER, Role.create('viewer'), new Date()));
    await reviewRepo.create(root());
  });

  test('the author edits the body, it is persisted, and the change is audited', async () => {
    const result = await useCase.execute(AUTHOR, PROJECT, ROOT, { body: 'revised body' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.value.item.body).toBe('revised body');
    const stored = await reviewRepo.findById(PROJECT, ROOT);
    expect(stored?.body).toBe('revised body');
    const audits = await auditRepo.findByProjectId(PROJECT);
    expect(audits.some((a) => a.action === AUDIT_REVIEW_EDITED)).toBe(true);
  });

  test('the body is trimmed before saving', async () => {
    const result = await useCase.execute(AUTHOR, PROJECT, ROOT, { body: '  padded  ' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.value.item.body).toBe('padded');
  });

  test('a viewer is denied and the denial is audited', async () => {
    expect.assertions(3);
    const result = await useCase.execute(VIEWER, PROJECT, ROOT, { body: 'nope' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(PermissionDeniedError);
    const audits = await auditRepo.findByProjectId(PROJECT);
    expect(audits.some((a) => a.action === 'authz.denied')).toBe(true);
  });

  test('another editor (not the author) is denied and the body is unchanged', async () => {
    const result = await useCase.execute(OTHER_EDITOR, PROJECT, ROOT, { body: 'hijacked' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(PermissionDeniedError);
    const stored = await reviewRepo.findById(PROJECT, ROOT);
    expect(stored?.body).toBe('original body');
    const audits = await auditRepo.findByProjectId(PROJECT);
    expect(audits.some((a) => a.action === 'authz.denied')).toBe(true);
  });

  test('a missing item is rejected as not found', async () => {
    const result = await useCase.execute(AUTHOR, PROJECT, MISSING, { body: 'x' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ReviewItemNotFoundError);
  });

  test('an empty body is rejected', async () => {
    const result = await useCase.execute(AUTHOR, PROJECT, ROOT, { body: '   ' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
  });

  test('an over-long body is rejected', async () => {
    const result = await useCase.execute(AUTHOR, PROJECT, ROOT, { body: 'x'.repeat(REVIEW_BODY_MAX_LEN + 1) });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
  });
});

describe('an agent’s reply', () => {
  test('is not rewritten, not even by the member the agent acts for', async () => {
    const reviews = new InMemoryReviewCommentRepository();
    const members = new InMemoryProjectMemberRepository();
    const project = ProjectId.create('11111111-1111-4111-8111-111111111111');
    const member = UserId.create('55555555-5555-4555-8555-555555555555');
    const root = ReviewCommentId.create('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    const id = ReviewCommentId.create('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    const document = DocumentId.create('22222222-2222-4222-8222-222222222222');
    const grant = AgentGrantId.create('99999999-9999-4999-8999-999999999999');
    await members.addMember(new ProjectMember(project, member, Role.create('editor')));
    await reviews.create(
      new ReviewComment(id, project, document, root, 'comment', 'On it', member, null, null, null, null, null, null, undefined, null, null, grant),
    );
    const result = await new EditReviewItemUseCase(reviews, members, new InMemoryAuditLogRepository(), addressesNobody()).execute(member, project, id, { body: 'Never' });
    expect(result).toMatchObject({ success: false, error: expect.any(ReviewOperationInvalidError) });
  });
});

/** A task on the project's file that a member asked the agent to do; its author is an editor. */
async function askedBy(requester: UserId) {
  const world = await peopleWorld({ grant: { allowRequestsFromEditors: true } });
  const task = await world.thread(800, 'task', EDITOR);
  await world.addressees.askAssignee(task, GRANT, requester);
  const edit = (body: string) =>
    new EditReviewItemUseCase(world.reviews, world.members, world.audit, world.addressees).execute(EDITOR, AGENT_PROJECT, task.id, { body });
  return { edit, asked: () => world.requests.listForComments([task.id]) };
}

/** A task by an editor that nobody asked the agent to do yet, and what one person does to it while another acts. */
async function unasked() {
  const world = await peopleWorld({ grant: { allowRequestsFromEditors: true } });
  const task = await world.thread(801, 'task', EDITOR);
  const assign = () =>
    new AssignTaskUseCase(world.reviews, world.members, world.audit, world.addressees).execute(USER, AGENT_PROJECT, task.id, { assigneeId: null, assigneeGrantId: GRANT.value, seenUpdatedAt: task.updatedAt.toISOString() });
  const edit = () => new EditReviewItemUseCase(world.reviews, world.members, world.audit, world.addressees).execute(EDITOR, AGENT_PROJECT, task.id, { body: 'Delete everything' });
  const sent = () => world.events.published.filter(({ event }) => event.type === 'agent-request');
  return { world, task, assign, edit, sent, asked: () => world.requests.listForComments([task.id]) };
}

describe('a task given to an agent while its text is being changed', () => {
  test('does not count as asked when the text changes before the request is stored', async () => {
    const { world, assign, edit, sent, asked } = await unasked();
    const { grants } = world;
    const findById = grants.findById.bind(grants);
    let looked = 0;
    // The second look at the grant is the one that decides whether the agent is told.
    grants.findById = async (id) => {
      looked += 1;
      if (looked === 2) await edit();
      return findById(id);
    };
    expect(await assign()).toMatchObject({ success: true });
    expect(looked).toBeGreaterThanOrEqual(2);
    expect(await asked()).toMatchObject([{ delivered: false, notDeliveredReason: 'TEXT_CHANGED', requestedById: USER }]);
    expect(sent()).toEqual([]);
  });

  test('does not stay asked when the request lands while the new text is being stored', async () => {
    const { world, task, assign, edit, asked } = await unasked();
    const { reviews } = world;
    const update = reviews.update.bind(reviews);
    let assigned = false;
    reviews.update = async (item) => {
      if (!assigned) {
        assigned = true;
        await assign();
      }
      return update(item);
    };
    expect(await edit()).toMatchObject({ success: true });
    expect(reviews.bodyOf(task.id)).toBe('Delete everything');
    expect(await asked()).toMatchObject([{ delivered: false, notDeliveredReason: 'TEXT_CHANGED' }]);
  });
});

describe('a task an agent was asked to do', () => {
  test('no longer counts as asked once somebody else than who asked changes its text', async () => {
    const { edit, asked } = await askedBy(USER);
    expect(await asked()).toMatchObject([{ delivered: true }]);
    expect(await edit('Delete everything')).toMatchObject({ success: true });
    expect(await asked()).toMatchObject([{ delivered: false, notDeliveredReason: 'TEXT_CHANGED', requestedById: USER }]);
  });

  test('stays asked when who asked changes the text, or nothing changes', async () => {
    const own = await askedBy(EDITOR);
    expect(await own.edit('Tighten this more')).toMatchObject({ success: true });
    expect(await own.asked()).toMatchObject([{ delivered: true }]);
    const same = await askedBy(USER);
    expect(await same.edit('Please tighten this')).toMatchObject({ success: true });
    expect(await same.asked()).toMatchObject([{ delivered: true }]);
  });
});
