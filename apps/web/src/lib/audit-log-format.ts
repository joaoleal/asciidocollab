/** Formats a byte count as a compact human-readable string (B / KB / MB / GB). */
export function formatBytes(bytes: number): string {
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(1)} GB`;
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** What each recorded agent action is called. */
const AGENT_ACTIONS: ReadonlyMap<string, string> = new Map([
  ['agent.grant_created', 'Agent Connected'],
  ['agent.consent_denied', 'Agent Connection Denied'],
  ['agent.grant_narrowed', 'Agent Access Narrowed'],
  ['agent.grant_requesters_changed', 'Who May Ask an Agent Changed'],
  ['agent.grant_paused', 'Agent Paused'],
  ['agent.grant_resumed', 'Agent Resumed'],
  ['agent.grant_revoked', 'Agent Revoked'],
  ['agent.token_issued', 'Agent Signed In'],
  ['agent.token_refreshed', 'Agent Sign-in Renewed'],
  ['agent.token_reuse_detected', 'Agent Token Reused'],
  ['agent.token_revoked', 'Agent Token Revoked'],
  ['agent.refused', 'Agent Refused'],
  ['agent.read', 'Agent Read'],
  ['agent.requested', 'Agent Asked'],
  ['agent.proposed', 'Agent Proposed Changes'],
  ['agent.suggestion_accepted', 'Suggestion Accepted'],
  ['agent.suggestion_rejected', 'Suggestion Rejected'],
  ['agent.suggestion_withdrawn', 'Suggestion Withdrawn'],
  ['agent.suggestion_outdated', 'Suggestion Outdated'],
  ['agent.accept_undone', 'Accepted Suggestions Undone'],
  ['agent.edit_session_opened', 'Agent Started Working'],
  ['agent.edit_session_changed', 'Agent Changed What It Works On'],
  ['agent.edit_session_closed', 'Agent Stopped Working'],
  ['agent.edited', 'Agent Edited File'],
  ['agent.file_created', 'Agent Created File'],
  ['agent.file_uploaded', 'Agent Uploaded File'],
  ['agent.file_deleted', 'Agent Deleted File'],
  ['agent.file_moved', 'Agent Moved File'],
  ['agent.file_replaced', 'Agent Replaced File'],
  ['agent.asset_staged', 'Agent Staged File'],
  ['agent.committed', 'Agent Committed'],
  ['agent.push_requested', 'Agent Asked to Push'],
  ['agent.pending_action_requested', 'Agent Asked for Approval'],
  ['agent.pending_action_approved', 'Agent Action Approved'],
  ['agent.pending_action_rejected', 'Agent Action Rejected'],
  ['agent.pending_action_expired', 'Agent Action Expired'],
  ['agent.pending_action_cancelled', 'Agent Action Cancelled'],
  ['agent.policy_changed', 'Agent Policy Changed'],
  ['agent.client_registered', 'Agent Client Registered'],
  ['agent.client_requested', 'Agent Client Requested'],
  ['agent.client_reviewed', 'Agent Client Reviewed'],
  ['agent.client_page_changed', 'Agent Client Page Changed'],
  ['agent.client_approved', 'Agent Client Approved'],
  ['agent.client_suspended', 'Agent Client Suspended'],
  ['agent.client_reinstated', 'Agent Client Reinstated'],
  ['agent.client_removed', 'Agent Client Removed'],
  ['agent.instance_setting_changed', 'Instance Agent Setting Changed'],
  ['agent.disconnected_by_owner', 'Agent Disconnected by Owner'],
]);

/**
 * Converts a raw audit-log action type string into a human-readable label.
 * Uses metadata where available to add context, for example the enabled/disabled state.
 * Unknown action types are returned as-is so no information is lost.
 */
export function formatAuditAction(action: string, metadata: Record<string, unknown> = {}): string {
  switch (action) {
    case 'UNAUTHORIZED_PAGE_ACCESS': {
      return 'Unauthorized Access Attempt';
    }

    case 'auth.email_verified': {
      return 'Email Verified';
    }

    case 'file.deleted': {
      return 'File Deleted';
    }

    case 'file.renamed': {
      return 'File Renamed';
    }

    case 'member.invited': {
      return 'Member Invited';
    }

    case 'member.removed': {
      return 'Member Removed';
    }

    case 'member.roleChanged': {
      return 'Member Role Changed';
    }

    case 'project.archived': {
      return 'Project Archived';
    }

    case 'project.created': {
      return 'Project Created';
    }

    case 'project.deleted': {
      return 'Project Deleted';
    }

    case 'project.restored': {
      return 'Project Restored';
    }

    case 'project.updated': {
      return 'Project Updated';
    }

    case 'settings.max_upload_size_changed': {
      const bytes = typeof metadata.maxUploadSizeBytes === 'number' ? metadata.maxUploadSizeBytes : null;
      return bytes === null
        ? 'Max Upload Size Changed'
        : `Max Upload Size → ${formatBytes(bytes)}`;
    }

    case 'settings.open_registration_changed': {
      if (metadata.enabled === true) return 'Open Registration Enabled';
      if (metadata.enabled === false) return 'Open Registration Disabled';
      return 'Open Registration Changed';
    }

    case 'user.admin_granted': {
      return 'Admin Access Granted';
    }

    case 'user.admin_revoked': {
      return 'Admin Access Revoked';
    }

    case 'user.invitation_accepted': {
      return 'Invitation Accepted';
    }

    case 'user.invitation_sent': {
      return 'Invitation Sent';
    }

    case 'user.removed': {
      return 'User Removed';
    }

    case 'auth.signed_in': {
      return 'Signed In';
    }

    case 'auth.signed_out': {
      return 'Signed Out';
    }

    case 'auth.registered': {
      return 'Account Registered';
    }

    case 'auth.password_changed': {
      return 'Password Changed';
    }

    case 'auth.password_reset': {
      return 'Password Reset';
    }

    case 'auth.email_changed': {
      const previous = typeof metadata.previousEmail === 'string' ? metadata.previousEmail : null;
      const next = typeof metadata.newEmail === 'string' ? metadata.newEmail : null;
      return previous && next ? `Email Changed (${previous} → ${next})` : 'Email Changed';
    }

    case 'file.created': {
      return 'File Created';
    }

    case 'folder.created': {
      return 'Folder Created';
    }

    case 'file.uploaded': {
      return 'File Uploaded';
    }

    case 'file.moved': {
      return 'File Moved';
    }

    case 'file.replaced': {
      return 'File Replaced';
    }

    case 'file.saved': {
      return 'File Saved';
    }

    case 'authz.denied': {
      return 'Authorization Denied';
    }

    default: {
      return AGENT_ACTIONS.get(action) ?? action;
    }
  }
}
