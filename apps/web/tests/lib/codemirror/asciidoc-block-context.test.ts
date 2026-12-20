import type { InputStream, Stack } from '@lezer/lr';
import { blockContext } from '@/lib/codemirror/asciidoc-block-context';
import {
  createBlockContextLogic,
  HEADER_START, HEADER_AFTER_TITLE, HEADER_AFTER_AUTHOR, BODY, openFence, headerContext, headerState, openVerbatimFence, type BlockContext,
  placeNextCell, type TableFrame,
} from '@/lib/codemirror/asciidoc-block-context-logic';

/**
 * The document-header state machine that decides where a byline may be recognised. Driven directly
 * here (a `ContextTracker` exposes its spec only through the parser, so `shift` is invoked through the
 * same interface lezer uses); the end-to-end transitions are asserted in `asciidoc-grammar.test.ts`.
 */

// Term ids are arbitrary but must be distinct, exactly as in the generated parser.
const TERMS: Record<string, number> = {
  docTitleToken: 1, attrEntryToken: 2, commentLineToken: 3, blankLineToken: 4,
  authorLineToken: 5, revisionLineToken: 6,
  heading1Token: 7, paragraphLineToken: 8, listingDelim: 9, blockAttrToken: 10, blockTitleToken: 11,
  exampleDelim: 12, exampleEndDelim: 13, sidebarDelim: 14, sidebarEndDelim: 15,
  quoteDelim: 16, quoteEndDelim: 17, openDelim: 18, openEndDelim: 19,
};

const tracker = createBlockContextLogic(TERMS) as unknown as {
  shift: (context: BlockContext, term: number, stack: Stack, input: InputStream) => BlockContext;
  hash: (context: BlockContext) => number;
};

/** Feed a run of terms through the tracker from the initial state and return where it lands. */
function walk(...terms: number[]): BlockContext {
  let context = headerContext(HEADER_START);
  for (const term of terms) {
    context = tracker.shift(context, term, null as unknown as Stack, null as unknown as InputStream);
  }
  return context;
}

describe('blockContext (production binding)', () => {
  test('is the tracker the grammar names, bound to the generated term ids', () => {
    expect(blockContext).toBeDefined();
    expect(blockContext).toHaveProperty('start', headerContext(HEADER_START));
  });
});

describe('createBlockContextLogic', () => {
  test('starts before the title', () => {
    expect(walk()).toBe(headerContext(HEADER_START));
  });

  test('the document title opens the author position', () => {
    expect(walk(TERMS.docTitleToken)).toBe(headerContext(HEADER_AFTER_TITLE));
  });

  test('entries, comments and blank lines above the title keep the header ahead', () => {
    expect(walk(TERMS.commentLineToken, TERMS.attrEntryToken, TERMS.blankLineToken)).toBe(headerContext(HEADER_START));
    expect(walk(TERMS.commentLineToken, TERMS.attrEntryToken, TERMS.docTitleToken)).toBe(headerContext(HEADER_AFTER_TITLE));
  });

  test('a block-attribute line above the title keeps the header ahead', () => {
    // Asciidoctor runs `parse_block_metadata_lines` BEFORE it looks for the doctitle and carries the
    // attributes onto the document, so `[#custom-id]` / `[.lead]` above `= Title` leaves a real header.
    expect(walk(TERMS.blockAttrToken)).toBe(headerContext(HEADER_START));
    expect(walk(TERMS.blockAttrToken, TERMS.docTitleToken, TERMS.authorLineToken)).toBe(headerContext(HEADER_AFTER_AUTHOR));
  });

  test('a block TITLE above the document title means there is no header', () => {
    // parser.rb: "block title is not allowed above document title" — Asciidoctor finalizes the header
    // and never parses header metadata, so no byline may follow.
    expect(walk(TERMS.blockTitleToken)).toBe(headerContext(BODY));
    expect(walk(TERMS.blockTitleToken, TERMS.docTitleToken)).toBe(headerContext(BODY));
  });

  test('a body block before the title means the document has no header', () => {
    expect(walk(TERMS.paragraphLineToken)).toBe(headerContext(BODY));
    expect(walk(TERMS.paragraphLineToken, TERMS.docTitleToken)).toBe(headerContext(BODY));
    expect(walk(TERMS.heading1Token, TERMS.docTitleToken)).toBe(headerContext(BODY));
  });

  test('entries and comments between the title and the author line are transparent', () => {
    expect(walk(TERMS.docTitleToken, TERMS.attrEntryToken, TERMS.commentLineToken)).toBe(headerContext(HEADER_AFTER_TITLE));
    expect(walk(TERMS.docTitleToken, TERMS.attrEntryToken, TERMS.authorLineToken)).toBe(headerContext(HEADER_AFTER_AUTHOR));
  });

  test('a blank line after the title ends the header', () => {
    expect(walk(TERMS.docTitleToken, TERMS.blankLineToken)).toBe(headerContext(BODY));
  });

  test('entries and comments between the author and revision lines are transparent', () => {
    expect(walk(TERMS.docTitleToken, TERMS.authorLineToken, TERMS.attrEntryToken)).toBe(headerContext(HEADER_AFTER_AUTHOR));
    expect(walk(TERMS.docTitleToken, TERMS.authorLineToken, TERMS.commentLineToken, TERMS.revisionLineToken))
      .toBe(headerContext(BODY));
  });

  test('anything else at the author position ends the header', () => {
    // The listing fence also opens a block, so the context records it besides leaving the header.
    const afterFence = walk(TERMS.docTitleToken, TERMS.listingDelim);
    expect(headerState(afterFence)).toBe(BODY);
    expect(openVerbatimFence(afterFence)).not.toBeNull();
    expect(walk(TERMS.docTitleToken, TERMS.listingDelim, TERMS.listingDelim)).toBe(headerContext(BODY));
    expect(walk(TERMS.docTitleToken, TERMS.authorLineToken, TERMS.paragraphLineToken)).toBe(headerContext(BODY));
  });

  test('BODY is absorbing — a later title opens no second header', () => {
    expect(walk(TERMS.docTitleToken, TERMS.authorLineToken, TERMS.revisionLineToken, TERMS.docTitleToken))
      .toBe(headerContext(BODY));
    expect(walk(TERMS.paragraphLineToken, TERMS.docTitleToken, TERMS.attrEntryToken)).toBe(headerContext(BODY));
  });

  test('a plain header state hashes to its own number', () => {
    for (const header of [HEADER_START, HEADER_AFTER_TITLE, HEADER_AFTER_AUTHOR, BODY]) {
      expect(tracker.hash(headerContext(header))).toBe(header);
    }
  });
});

/** Shift one fence token whose line is `fence`, as lezer does: the input starts at the token. */
function shiftFence(context: BlockContext, term: number, fence: string): BlockContext {
  const input = { peek: (offset: number) => (offset < fence.length ? fence.codePointAt(offset) ?? -1 : 10) };
  return tracker.shift(context, term, null as unknown as Stack, input as unknown as InputStream);
}

describe('the open compound-block fences', () => {
  test('a fence the parser inserts while recovering at the end of input is the canonical fence', () => {
    // Error recovery shifts a zero-length fence token where the text holds no fence, even at the end of
    // the document, where every peek is -1; reading a run of that would never end.
    const atEnd = tracker.shift(headerContext(BODY), TERMS.exampleDelim, null as unknown as Stack, { peek: () => -1 } as unknown as InputStream);
    expect(openFence(atEnd)).toBe('====');
    const overText = shiftFence(headerContext(BODY), TERMS.sidebarDelim, 'text');
    expect(openFence(overText)).toBe('****');
  });

  test('no block is open in the header states', () => {
    for (const header of [HEADER_START, HEADER_AFTER_TITLE, HEADER_AFTER_AUTHOR, BODY]) expect(openFence(headerContext(header))).toBeNull();
  });

  test('records each opening fence, innermost last, and drops it at its closing fence', () => {
    const example = shiftFence(headerContext(BODY), TERMS.exampleDelim, '====');
    expect(openFence(example)).toBe('====');
    const sidebar = shiftFence(example, TERMS.sidebarDelim, '****');
    expect(openFence(sidebar)).toBe('****');
    const nested = shiftFence(sidebar, TERMS.exampleDelim, '======');
    expect(openFence(nested)).toBe('======');
    expect(openFence(shiftFence(nested, TERMS.exampleEndDelim, '======'))).toBe('****');
    expect(shiftFence(example, TERMS.exampleEndDelim, '====')).toBe(headerContext(BODY));
  });

  test('keeps the open fences across ordinary blocks, and gives the same stack the same hash', () => {
    const open = shiftFence(headerContext(BODY), TERMS.openDelim, '--');
    expect(tracker.shift(open, TERMS.paragraphLineToken, null as unknown as Stack, null as unknown as InputStream)).toBe(open);
    const again = shiftFence(headerContext(BODY), TERMS.openDelim, '--');
    expect(again).toEqual(open);
    expect(tracker.hash(again)).toBe(tracker.hash(open));
    expect(tracker.hash(open)).toBeGreaterThan(BODY);
  });

  test('a fence opened in the header ends the header', () => {
    expect(openFence(shiftFence(headerContext(HEADER_AFTER_TITLE), TERMS.quoteDelim, '____'))).toBe('____');
    expect(shiftFence(shiftFence(headerContext(HEADER_AFTER_TITLE), TERMS.quoteDelim, '____'), TERMS.quoteEndDelim, '____')).toBe(headerContext(BODY));
  });
});

describe('a table frame', () => {
  test('is the same value in every row after the first, so a long table adds no contexts as it grows', () => {
    let table: TableFrame = {
      fence: '|===', separator: '|', styles: ['d', 'm'], header: true,
      row: -1, column: 2, cells: 0, covered: [false, false], below: [0, 0],
    };
    const seen = new Set<string>();
    for (let cell = 0; cell < 400; cell++) {
      table = placeNextCell(table);
      table = { ...table, column: table.column + 1, cells: table.cells + 1 };
      if (cell >= 4) seen.add(JSON.stringify(table));
    }
    expect(seen.size).toBe(2);
    expect(table.row).toBe(1);
  });
});
