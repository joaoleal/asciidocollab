import type convict from 'convict';
import type { RecordRetentionDays } from '@asciidocollab/domain';

/** When old records are deleted, and how many at a time. */
export interface CleanUpConfig {
  /** Minutes between two clean-ups. */
  intervalMinutes: number;
  /** Most records one statement deletes. */
  batchSize: number;
  /** Days each kind of record is kept after it ended. */
  retentionDays: RecordRetentionDays;
  /** Days the marks on text that agents changed are kept. */
  agentChangeMarkerDays: number;
}

/**
 * Describes one number of the clean-up.
 *
 * @param name - The variable's name after `ASCIIDOCOLLAB_CLEAN_UP_`.
 * @param purpose - What it sets.
 * @param value - The default.
 * @returns The convict entry, which refuses anything but a whole number from 1.
 */
function positive(name: string, purpose: string, value: number): convict.SchemaObj<number> {
  return { doc: purpose, format: 'positive-int', default: value, env: `ASCIIDOCOLLAB_CLEAN_UP_${name}` };
}

/** Convict schema fragment of the clean-up of old records. */
export const cleanUpSchema: convict.Schema<CleanUpConfig> = {
  intervalMinutes: positive('INTERVAL_MINUTES', 'Minutes between two clean-ups of old records.', 60),
  batchSize: { ...positive('BATCH_SIZE', 'Most records one statement of the clean-up deletes, up to 10,000.', 1000), format: 'batch-size' },
  retentionDays: {
    routineAgentActivity: positive('AGENT_READS_DAYS', "Days the record of agents' reads, sign-ins and edit sessions is kept.", 90),
    readNotifications: positive('READ_NOTIFICATIONS_DAYS', 'Days a notification is kept after it was read.', 30),
    notifications: positive('NOTIFICATIONS_DAYS', 'Days any notification is kept, read or not.', 90),
    decidedActions: positive('DECIDED_ACTIONS_DAYS', 'Days an approval request is kept after it was decided or expired.', 90),
    emptyProposals: positive('EMPTY_PROPOSALS_DAYS', 'Days a proposal is kept after it was made, once no suggestion of it is left.', 90),
    agentUsage: positive('AGENT_USAGE_DAYS', "Days the daily counts of agents' edits are kept.", 90),
    unapprovedAgentClients: positive('UNAPPROVED_AGENT_CLIENTS_DAYS', 'Days a program that asked to be let in waits for an administrator.', 30),
    invitations: positive('INVITATIONS_DAYS', 'Days an invitation is kept after it expired.', 90),
    gitOperations: positive('GIT_OPERATIONS_DAYS', "Days a finished git operation is kept, beyond a project's newest ones.", 90),
  },
  agentChangeMarkerDays: positive('AGENT_CHANGE_MARKERS_DAYS', 'Days the marks on text that agents changed are kept.', 30),
};
