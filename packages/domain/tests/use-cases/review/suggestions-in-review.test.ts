import {
  AUDIT_REVIEW_ITEM_DELETED,
  DeleteReviewItemUseCase,
  DocumentId,
  EditReviewItemUseCase,
  ProjectId,
  ProjectMember,
  ReplyToThreadUseCase,
  ReviewOperationInvalidError,
  Role,
  UserId,
} from '../../../src';
import { InMemoryAuditLogRepository, InMemoryProjectMemberRepository, InMemoryReviewCommentRepository } from '../../ports';
import { makeSuggestion } from './suggestion-factory';
import { addressesNobody } from './people-world';

const PROJECT = ProjectId.create('11111111-1111-4111-8111-111111111111');
const DOCUMENT = DocumentId.create('22222222-2222-4222-8222-222222222222');
const EDITOR = UserId.create('55555555-5555-4555-8555-555555555555');

describe('a suggestion among the other review items', () => {
  const reviews = new InMemoryReviewCommentRepository();
  const members = new InMemoryProjectMemberRepository();
  const audit = new InMemoryAuditLogRepository();
  const suggestion = makeSuggestion({ projectId: PROJECT, documentId: DOCUMENT, authorId: EDITOR });
  const orphan = makeSuggestion({ projectId: PROJECT, documentId: null, authorId: EDITOR });

  beforeAll(async () => {
    await members.addMember(new ProjectMember(PROJECT, EDITOR, Role.create('editor'), new Date()));
    await reviews.create(suggestion);
    await reviews.create(orphan);
  });

  it('can be replied to like a comment', async () => {
    const result = await new ReplyToThreadUseCase(reviews, members, audit, addressesNobody()).execute(EDITOR, PROJECT, suggestion.id, { body: 'Why?' });
    expect(result).toMatchObject({ success: true, value: { reply: { parentId: suggestion.id } } });
  });

  it('cannot be replied to once its file is gone', async () => {
    const result = await new ReplyToThreadUseCase(reviews, members, audit, addressesNobody()).execute(EDITOR, PROJECT, orphan.id, { body: 'Why?' });
    expect(result).toMatchObject({ success: false, error: expect.any(ReviewOperationInvalidError) });
  });

  it('is not deleted like a comment, which would hide the decision from the audit log', async () => {
    const result = await new DeleteReviewItemUseCase(reviews, members, audit).execute(EDITOR, PROJECT, suggestion.id);
    expect(result).toMatchObject({ success: false, error: expect.any(ReviewOperationInvalidError) });
    expect(await reviews.findById(PROJECT, suggestion.id)).not.toBeNull();
    const entries = await audit.findByProjectId(PROJECT);
    expect(entries.map((entry) => entry.action)).not.toContain(AUDIT_REVIEW_ITEM_DELETED);
  });

  it('is not reworded, which would change what others are about to accept', async () => {
    const result = await new EditReviewItemUseCase(reviews, members, audit, addressesNobody()).execute(EDITOR, PROJECT, suggestion.id, { body: 'Other' });
    expect(result).toMatchObject({ success: false, error: expect.any(ReviewOperationInvalidError) });
  });
});
