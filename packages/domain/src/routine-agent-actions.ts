import {
  AUDIT_AGENT_EDIT_SESSION_CHANGED,
  AUDIT_AGENT_EDIT_SESSION_CLOSED,
  AUDIT_AGENT_EDIT_SESSION_OPENED,
  AUDIT_AGENT_READ,
  AUDIT_AGENT_TOKEN_ISSUED,
  AUDIT_AGENT_TOKEN_REFRESHED,
} from './audit-actions';

/**
 * What an agent at work records all the time and that changes nothing: its reads, sign-ins and edit sessions.
 * A list of its activity leaves them out unless asked, and only these are ever deleted from the audit log.
 */
export const ROUTINE_AGENT_ACTIONS: readonly string[] = [
  AUDIT_AGENT_READ,
  AUDIT_AGENT_TOKEN_ISSUED,
  AUDIT_AGENT_TOKEN_REFRESHED,
  AUDIT_AGENT_EDIT_SESSION_OPENED,
  AUDIT_AGENT_EDIT_SESSION_CHANGED,
  AUDIT_AGENT_EDIT_SESSION_CLOSED,
];
