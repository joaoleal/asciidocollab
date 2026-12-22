import { AssignTaskUseCase, CreateReviewCommentUseCase, EditReviewItemUseCase, ReviewItemChangedError, REVIEW_MENTIONS_MAX, ReplyToThreadUseCase, UserId, ValidationError } from '../../../src';
import type { CreateReviewItemCommand, DiscussionItemKind, ReviewComment, ReviewMentionTargets } from '../../../src';
import { GRANT, OTHER_PROJECT, PROJECT, USER, uuid } from '../agent/agent-read-world';
import { EDITOR, STRANGER, VIEWER, peopleWorld, type PeopleWorld } from './people-world';

const NOBODY: ReviewMentionTargets = { userIds: [], grantIds: [] };

const requestEvents = (world: PeopleWorld) => world.events.published.filter(({ event }) => event.type === 'agent-request');

const notices = (world: PeopleWorld, userId: UserId) => world.notifications.listForUser(userId, { unreadOnly: false, limit: 50 });

function create(world: PeopleWorld, mentions: ReviewMentionTargets, actor: UserId = USER, kind: DiscussionItemKind = 'comment') {
  const command: CreateReviewItemCommand = {
    kind,
    body: '@Rui please look, @Writer please fix',
    anchor: { relPos: null, quote: { prefix: '', exact: 'Hello', suffix: '' }, lineHint: 1, sectionId: null },
    mentions,
  };
  return new CreateReviewCommentUseCase(world.reviews, world.members, world.audit, world.addressees).execute(actor, PROJECT, world.document, command);
}

function assign(
  world: PeopleWorld,
  task: ReviewComment,
  command: { assigneeId?: string; assigneeGrantId?: string; dueDate?: string; seenUpdatedAt?: string | null },
  actor: UserId = USER,
) {
  const useCase = new AssignTaskUseCase(world.reviews, world.members, world.audit, world.addressees);
  return useCase.execute(actor, PROJECT, task.id, { assigneeId: null, seenUpdatedAt: task.updatedAt.toISOString(), ...command });
}

describe('naming people and agents in a comment', () => {
  it('keeps whom it names, notifies the people once and asks the agent', async () => {
    const world = await peopleWorld();

    const result = await create(world, { userIds: [EDITOR, EDITOR, VIEWER], grantIds: [GRANT] });

    if (!result.success) throw result.error;
    const { item } = result.value;
    const mentions = await world.mentions.listForComments([item.id]);
    expect(mentions.map((mention) => (mention.targetUserId ?? mention.targetGrantId)?.value)).toEqual([EDITOR.value, VIEWER.value, GRANT.value]);
    const [notice, ...rest] = await notices(world, EDITOR);
    expect(rest).toEqual([]);
    expect(notice).toMatchObject({
      kind: 'MENTIONED',
      projectId: PROJECT,
      subjectType: 'ReviewComment',
      subjectId: item.id.value,
      text: 'Ana mentioned you in Book: "@Rui please look, @Writer please fix"',
    });
    expect(await notices(world, VIEWER)).toHaveLength(1);
    expect(requestEvents(world)).toHaveLength(1);
    expect(await world.requests.listForComments([item.id])).toMatchObject([{ delivered: true, requestedById: USER }]);
  });

  it('does not notify people who name themselves', async () => {
    const world = await peopleWorld();
    await create(world, { userIds: [USER], grantIds: [] });
    expect(await notices(world, USER)).toEqual([]);
  });

  it("records that an editor's mention did not reach an agent whose user did not allow it", async () => {
    const world = await peopleWorld();
    const result = await create(world, { userIds: [], grantIds: [GRANT] }, EDITOR);
    if (!result.success) throw result.error;
    expect(await world.requests.listForComments([result.value.item.id])).toMatchObject([{ delivered: false, notDeliveredReason: 'NOT_ALLOWED' }]);
    expect(requestEvents(world)).toEqual([]);
  });

  it.each([
    ['someone outside the project', { userIds: [STRANGER], grantIds: [] }],
    ['more than one comment may name', { userIds: Array.from({ length: REVIEW_MENTIONS_MAX + 1 }, (_, index) => UserId.create(uuid(900 + index))), grantIds: [] }],
  ])('stores nothing when it names %s', async (_case, targets) => {
    const world = await peopleWorld();
    const result = await create(world, targets);
    expect(!result.success && result.error).toBeInstanceOf(ValidationError);
    expect(await world.reviews.listByDocument(PROJECT, world.document, { includeResolved: true })).toEqual([]);
  });

  it('stores nothing when it names an agent that is not connected to the project', async () => {
    const world = await peopleWorld({ grant: { projects: [{ projectId: OTHER_PROJECT, removedAt: null, removedReason: null }] } });
    const result = await create(world, { userIds: [], grantIds: [GRANT] });
    expect(!result.success && result.error).toBeInstanceOf(ValidationError);
    expect(await world.reviews.listByDocument(PROJECT, world.document, { includeResolved: true })).toEqual([]);
  });

  it('works the same in a reply, linking to the thread', async () => {
    const world = await peopleWorld();
    const root = await world.thread(800);
    const useCase = new ReplyToThreadUseCase(world.reviews, world.members, world.audit, world.addressees);

    const result = await useCase.execute(USER, PROJECT, root.id, { body: 'And you, @Rui?', mentions: { userIds: [EDITOR], grantIds: [GRANT] } });

    if (!result.success) throw result.error;
    expect(await notices(world, EDITOR)).toMatchObject([{ subjectId: root.id.value }]);
    expect(requestEvents(world)[0].event).toMatchObject({ threadId: root.id.value, text: 'And you, @Rui?' });
    const refused = await useCase.execute(USER, PROJECT, root.id, { body: 'Hi', mentions: { userIds: [STRANGER], grantIds: [] } });
    expect(refused.success).toBe(false);
  });

  it("tells an agent's user when the agent names them, by the agent's name", async () => {
    const world = await peopleWorld();
    const root = await world.thread(800);
    await world.addressees.mention(root, { userId: USER, agentName: 'Writer' }, { userIds: [USER], grantIds: [GRANT] });
    expect(await notices(world, USER)).toMatchObject([{ text: expect.stringContaining('Writer mentioned you') }]);
    expect(await world.requests.listForComments([root.id])).toMatchObject([{ delivered: false, notDeliveredReason: 'FROM_AGENT' }]);
  });
});

describe('giving a task to an agent', () => {
  it('assigns it and asks the agent with the text of the task', async () => {
    const world = await peopleWorld();
    const task = await world.thread(800, 'task');

    const result = await assign(world, task, { assigneeGrantId: GRANT.value });

    if (!result.success) throw result.error;
    expect(result.value.item.assigneeGrantId).toEqual(GRANT);
    expect(requestEvents(world)).toMatchObject([{ event: { threadId: task.id.value, text: 'Please tighten this' } }]);
    const audits = await world.audit.findByProjectId(PROJECT);
    expect(audits.find(({ action }) => action === 'review.assigned')?.metadata).toMatchObject({ assigneeId: null, assigneeGrantId: GRANT.value });
  });

  it('assigns it for another editor too, and records that the agent was not asked', async () => {
    const world = await peopleWorld();
    const task = await world.thread(800, 'task');
    const result = await assign(world, task, { assigneeGrantId: GRANT.value }, EDITOR);
    expect(result.success).toBe(true);
    expect(await world.requests.listForComments([task.id])).toMatchObject([{ delivered: false, notDeliveredReason: 'NOT_ALLOWED', requestedById: EDITOR }]);
  });

  it('does not ask again when only the due date changes', async () => {
    const world = await peopleWorld();
    const task = await world.thread(800, 'task');
    await assign(world, task, { assigneeGrantId: GRANT.value });
    await assign(world, task, { assigneeGrantId: GRANT.value, dueDate: '2027-01-01' });
    expect(requestEvents(world)).toHaveLength(1);
  });

  it('refuses with a conflict when the text changed since the person saw it, and asks nobody', async () => {
    const world = await peopleWorld();
    const task = await world.thread(800, 'task');
    const seen = task.updatedAt.toISOString();
    await new EditReviewItemUseCase(world.reviews, world.members, world.audit, world.addressees).execute(USER, PROJECT, task.id, { body: 'Delete everything' });

    const result = await assign(world, task, { assigneeGrantId: GRANT.value, seenUpdatedAt: seen });

    expect(result).toMatchObject({ success: false, error: expect.any(ReviewItemChangedError) });
    const stored = await world.reviews.findById(PROJECT, task.id);
    expect(stored?.assigneeGrantId).toBeNull();
    expect(requestEvents(world)).toEqual([]);
    expect(await world.requests.listForComments([task.id])).toEqual([]);
  });

  it('refuses with a conflict when the text changes while the task is being given', async () => {
    const world = await peopleWorld();
    const task = await world.thread(800, 'task');
    const update = world.reviews.update.bind(world.reviews);
    let changing = true;
    world.reviews.update = async (item) => {
      if (changing) {
        changing = false;
        await new EditReviewItemUseCase(world.reviews, world.members, world.audit, world.addressees).execute(USER, PROJECT, task.id, { body: 'Delete everything' });
      }
      return update(item);
    };

    const result = await assign(world, task, { assigneeGrantId: GRANT.value });

    expect(result).toMatchObject({ success: false, error: expect.any(ReviewItemChangedError) });
    const stored = await world.reviews.findById(PROJECT, task.id);
    expect(stored?.assigneeGrantId).toBeNull();
    expect(requestEvents(world)).toEqual([]);
  });

  it('refuses to give a task to an agent without the version the person saw, but a person needs none', async () => {
    const world = await peopleWorld();
    const task = await world.thread(800, 'task');
    const unseen = await assign(world, task, { assigneeGrantId: GRANT.value, seenUpdatedAt: null });
    expect(unseen).toMatchObject({ success: false, error: expect.any(ValidationError) });
    const person = await assign(world, task, { assigneeId: EDITOR.value, seenUpdatedAt: null });
    expect(person.success).toBe(true);
  });

  it('refuses an agent that is not connected, and a task given to a person and an agent at once', async () => {
    const world = await peopleWorld();
    const task = await world.thread(800, 'task');
    const unknown = await assign(world, task, { assigneeGrantId: uuid(999) });
    const both = await assign(world, task, { assigneeGrantId: GRANT.value, assigneeId: EDITOR.value });
    expect([unknown.success, both.success]).toEqual([false, false]);
    const stored = await world.reviews.findById(PROJECT, task.id);
    expect(stored?.assigneeGrantId).toBeNull();
    expect(requestEvents(world)).toEqual([]);
  });

  it('creates a task without naming anyone as before', async () => {
    const world = await peopleWorld();
    const result = await create(world, NOBODY, USER, 'task');
    expect(result.success).toBe(true);
    expect(world.events.published).toEqual([]);
  });
});
