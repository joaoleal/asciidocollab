/** @file Value objects of the live side: content versions, revisions and the journal retention rule. */
export { ContentVersion } from './content-version';
export { Revision } from './revision';
export type { RevisionProperties } from './revision';
export { AGENT_ACTIVITY_WINDOW_MS, REVISION_COALESCE_MS, journalRetained } from './journal-retention';
export type { JournalUse } from './journal-retention';
export { REGION_CLAIM_LIFETIME_MS, RegionClaim } from './region-claim';
export type { RegionClaimProperties } from './region-claim';
