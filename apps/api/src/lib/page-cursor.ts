import { KEYED_PAGE_CURSOR_MAX_LENGTH, KEYED_PAGE_CURSOR_PATTERN } from '@asciidocollab/domain';

/**
 * Query-string schema of a list's `cursor`: the opaque `nextCursor` a previous page handed out, which
 * carries that page's last sort key, so it is longer than an id.
 */
export const PAGE_CURSOR = { type: 'string', minLength: 1, maxLength: KEYED_PAGE_CURSOR_MAX_LENGTH, pattern: KEYED_PAGE_CURSOR_PATTERN } as const;
