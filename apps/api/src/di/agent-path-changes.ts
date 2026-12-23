import { MoveFileUseCase, RenameFileUseCase } from '@asciidocollab/domain';
import { renderAttributesOf } from '../lib/render-attributes';
import type {
  AuditLogRepository,
  CollaborativeContentEditor,
  CollaborativeContentReader,
  DocumentRepository,
  FileNodeRepository,
  Logger,
  ProjectFileStore,
  ProjectMemberRepository,
  ProjectRenderConfigRepository,
  ProjectRepository,
} from '@asciidocollab/domain';

/** What an agent's move and rename are built from: the stores a person's own move and rename use. */
export interface AgentPathChangeInput {
  /** Project memberships, for the role check. */
  readonly members: ProjectMemberRepository;
  /** The file tree. */
  readonly fileNodes: FileNodeRepository;
  /** Stored project bytes. */
  readonly fileStore: ProjectFileStore;
  /** The audit log. */
  readonly auditLogs: AuditLogRepository;
  /** Text files' live documents, whose references are rewritten through collaboration. */
  readonly documents: DocumentRepository;
  /** Rewrites and reads references in open documents. */
  readonly contentEditor: CollaborativeContentEditor & CollaborativeContentReader;
  /** The project's main file, which decides what each file inherits. */
  readonly projects: ProjectRepository;
  /** The project-wide render options. */
  readonly renderConfigs: ProjectRenderConfigRepository;
  /** Where failures after the fact are reported. */
  readonly logger: Logger;
}

/**
 * Builds the move and rename an agent's request runs, wired as a person's own so the references they
 * rewrite are found the same way: every render option the project sets decides the conditional regions.
 *
 * @param input - The stores both use cases read and write.
 * @returns The move and the rename.
 */
export function agentPathChanges(input: AgentPathChangeInput): { move: MoveFileUseCase; rename: RenameFileUseCase } {
  const { members, fileNodes, fileStore, auditLogs, documents, contentEditor, projects, renderConfigs, logger } = input;
  return {
    move: new MoveFileUseCase(members, fileNodes, fileStore, auditLogs, logger, documents, contentEditor, contentEditor, projects, renderConfigs, renderAttributesOf),
    rename: new RenameFileUseCase(members, fileNodes, auditLogs, fileStore, logger, projects, documents, contentEditor, contentEditor, renderConfigs, renderAttributesOf),
  };
}
