import {
  MAX_HEADING_LEVEL,
  parseLevelOffset,
  computeHeadingLevels,
  headingTitle,
  isBoundaryBlockConstruct,
  type IncludeResolutionContext,
} from '@/lib/codemirror/asciidoc-effective-levels';

describe('parseLevelOffset', () => {
  test('relative +N / -N', () => {
    expect(parseLevelOffset(':leveloffset: +1')).toEqual({ kind: 'relative', delta: 1 });
    expect(parseLevelOffset(':leveloffset: -2')).toEqual({ kind: 'relative', delta: -2 });
  });
  test('absolute N', () => {
    expect(parseLevelOffset(':leveloffset: 2')).toEqual({ kind: 'set', value: 2 });
  });
  test('unset via suffix `!`, prefix `!`, or empty value', () => {
    expect(parseLevelOffset(':leveloffset!:')).toEqual({ kind: 'unset' });
    expect(parseLevelOffset(':!leveloffset:')).toEqual({ kind: 'unset' }); // Asciidoctor prefix-unset form
    expect(parseLevelOffset(':leveloffset:')).toEqual({ kind: 'unset' });
  });
  test('non-leveloffset line → null', () => {
    expect(parseLevelOffset(':author: x')).toBeNull();
    expect(parseLevelOffset('== Heading')).toBeNull();
  });
});

describe('computeHeadingLevels', () => {
  test('raw levels from marker count (== → 1, === → 2)', () => {
    const infos = computeHeadingLevels('= Title\n\n== One\n\n=== Two\n');
    expect(infos.map((index) => index.effectiveLevel)).toEqual([0, 1, 2]);
    expect(infos.map((index) => index.rawLevel)).toEqual([0, 1, 2]);
  });

  test('in-file :leveloffset: +1 shifts subsequent headings (document order)', () => {
    const source = '== Before\n\n:leveloffset: +1\n\n== After\n';
    const infos = computeHeadingLevels(source);
    expect(infos[0].effectiveLevel).toBe(1); // before the offset
    expect(infos[1].effectiveLevel).toBe(2); // shifted by +1
  });

  test(':leveloffset!: unsets back to the inherited base', () => {
    const source = ':leveloffset: +2\n\n== A\n\n:leveloffset!:\n\n== B\n';
    const infos = computeHeadingLevels(source);
    expect(infos[0].effectiveLevel).toBe(3); // 1 + 2
    expect(infos[1].effectiveLevel).toBe(1); // reset
  });

  test('absolute :leveloffset: 0 then relative', () => {
    const source = ':leveloffset: 1\n\n== A\n\n:leveloffset: +1\n\n== B\n';
    const infos = computeHeadingLevels(source);
    expect(infos[0].effectiveLevel).toBe(2); // 1 + 1
    expect(infos[1].effectiveLevel).toBe(3); // 1 + 1 + 1
  });

  test('inherited offset is added to every heading', () => {
    const infos = computeHeadingLevels('== A\n', 2);
    expect(infos[0].effectiveLevel).toBe(3);
  });

  // ── Attribute-form :leveloffset: combined with the inherited include offset ──
  // The file's structural understanding must reflect BOTH the offset inherited from ancestor
  // includes (leveloffset= option / parent attribute form) AND an attribute-form `:leveloffset:`
  // applied in document order within the file, exactly as the assembled preview renders it.

  test('attribute-form :leveloffset: +1 composes with a non-zero inherited offset', () => {
    // Inherited +1 (the file was included with leveloffset=+1); a `== After` raw level 1 is
    // effective 2 before the attribute-form entry, and a further relative `:leveloffset: +1`
    // makes the next heading effective 3.
    const source = '== Before\n\n:leveloffset: +1\n\n== After\n';
    const infos = computeHeadingLevels(source, 1);
    expect(infos[0].effectiveLevel).toBe(2); // 1 (raw) + 1 (inherited)
    expect(infos[1].effectiveLevel).toBe(3); // 1 (raw) + 1 (inherited) + 1 (attribute form)
  });

  test('attribute-form :leveloffset!: resets to the inherited base, not to zero', () => {
    const source = ':leveloffset: +2\n\n== A\n\n:leveloffset!:\n\n== B\n';
    const infos = computeHeadingLevels(source, 1);
    expect(infos[0].effectiveLevel).toBe(4); // 1 (raw) + 1 (inherited) + 2 (attribute form)
    expect(infos[1].effectiveLevel).toBe(2); // 1 (raw) + 1 (inherited) — reset to the inherited base
  });

  test('an absolute attribute-form :leveloffset: N ignores the inherited base until unset', () => {
    // An absolute set replaces the running offset entirely (it does not add to the inherited base);
    // unsetting then returns to the inherited base.
    const source = ':leveloffset: 2\n\n== A\n\n:leveloffset!:\n\n== B\n';
    const infos = computeHeadingLevels(source, 1);
    expect(infos[0].effectiveLevel).toBe(3); // 1 (raw) + 2 (absolute set)
    expect(infos[1].effectiveLevel).toBe(2); // 1 (raw) + 1 (inherited base)
  });

  test('effective level beyond MAX is flagged', () => {
    const source = ':leveloffset: +5\n\n====== Deep\n';
    const infos = computeHeadingLevels(source);
    expect(infos[0].effectiveLevel).toBeGreaterThan(MAX_HEADING_LEVEL);
    expect(infos[0].beyondMax).toBe(true);
  });

  test('[discrete] / [float] headings are recognised', () => {
    const source = '[discrete]\n== Discrete One\n\n[float]\n=== Float Two\n\n== Normal\n';
    const infos = computeHeadingLevels(source);
    expect(infos[0].discrete).toBe(true);
    expect(infos[1].discrete).toBe(true);
    expect(infos[2].discrete).toBe(false);
  });

  test('headings inside a verbatim block are not counted', () => {
    const source = '== Real\n\n----\n== Not a heading\n----\n\n== Also Real\n';
    const infos = computeHeadingLevels(source);
    expect(infos.map((index) => index.line)).toEqual([1, 7]);
  });

  test('from offsets point at the line start', () => {
    const source = 'intro\n\n== Section\n';
    const infos = computeHeadingLevels(source);
    expect(source.slice(infos[0].from, infos[0].from + 2)).toBe('==');
  });

  // ── Block-boundary rule (paragraph absorption) ───────────────────────────────
  // A `==`-line glued to preceding prose (no blank line) is paragraph text, not a heading,
  // so it must never be folded or font-styled as one. Mirrors Asciidoctor + the Lezer grammar.

  test('a heading glued under prose is absorbed into the paragraph (not a heading)', () => {
    const infos = computeHeadingLevels('Some prose text\n== Section Foo\n');
    expect(infos).toHaveLength(0);
  });

  test('a heading after a closed delimited block (no blank line) is a heading', () => {
    // Asciidoctor renders `<h2>` here — a closing delimiter is a block boundary.
    const infos = computeHeadingLevels('****\nSidebar block\n****\n== Section Foo\n');
    expect(infos.map((info) => info.line)).toEqual([4]);
  });

  test('a blank line ends the paragraph so the next heading is recognised', () => {
    const infos = computeHeadingLevels('Some prose text\n\n== Section Foo\n');
    expect(infos.map((info) => info.line)).toEqual([3]);
  });

  test('headings glued under single-line block constructs are still headings', () => {
    for (const opener of ['[#myid]', '[.lead]', '.Block title', '// a comment', ':attr: val', 'image::pic.png[]']) {
      const infos = computeHeadingLevels(`${opener}\n== Heading\n`);
      expect(infos.map((info) => info.line)).toEqual([2]);
    }
  });

  test('a heading is suppressed after a list item with no blank line', () => {
    const infos = computeHeadingLevels('* item\n== Heading\n');
    expect(infos).toHaveLength(0);
  });

  test('only the first of a prose-glued heading run is absorbed; later sections still parse', () => {
    const infos = computeHeadingLevels('intro\n== Glued\n\n== Real\n');
    expect(infos.map((info) => info.line)).toEqual([4]);
  });
});

describe('isBoundaryBlockConstruct', () => {
  test('recognises attribute entries, block-attr/anchor lines, block titles, comments, block macros', () => {
    for (const line of [':attr: v', ':attr!:', '[.lead]', '[#id]', '[[id]]', '.Title', '// note', 'image::x.png[]']) {
      expect(isBoundaryBlockConstruct(line)).toBe(true);
    }
  });

  test('plain prose and list markers are not block constructs', () => {
    for (const line of ['Some prose', '* item', '- item', 'word word', '. ordered']) {
      expect(isBoundaryBlockConstruct(line)).toBe(false);
    }
  });
});

function makeIncludeContext(files: Record<string, string>, fromFileId: string): IncludeResolutionContext {
  return {
    fileId: fromFileId,
    getContent: (id) => files[id] ?? null,
    resolveInclude: (fromId, target) => {
      const directory = fromId.includes('/') ? fromId.slice(0, fromId.lastIndexOf('/') + 1) : '';
      const resolved = directory + target;
      return files[resolved] === undefined ? null : resolved;
    },
  };
}

describe('computeHeadingLevels with includeContext', () => {
  test('an include inside an inactive ifdef block does NOT contribute its leveloffset', () => {
    // flag is not defined anywhere → ifdef::flag[] region is inactive.
    // Without the fix, traceFinalOffset blindly follows the include and picks up :leveloffset: +1.
    const files = {
      'main.adoc': 'ifdef::flag[]\ninclude::child.adoc[]\nendif::[]\n== After\n',
      'child.adoc': ':leveloffset: +1\n',
    };
    const headings = computeHeadingLevels(files['main.adoc'], 0, makeIncludeContext(files, 'main.adoc'));
    // == After should be at effective level 1 (include inside inactive ifdef was skipped)
    expect(headings[0]?.effectiveLevel).toBe(1);
  });

  test('a file included via two sibling paths (diamond) contributes its leveloffset per occurrence', () => {
    // main → a → shared; main → b → shared. shared sets :leveloffset: +1 (attribute form, persists).
    // Ground truth (real Asciidoctor): includes are EXPANDED per occurrence, so the +1 is applied once
    // per path → == After renders at effective level 3 (<h4>). The editor walk mirrors that
    // per-occurrence expansion (path-stack cycle guard, not a permanent visited set), so it agrees with
    // the preview instead of deduping the diamond down to a single +1.
    const files = {
      'main.adoc': 'include::a.adoc[]\ninclude::b.adoc[]\n== After\n',
      'a.adoc': 'include::shared.adoc[]\n',
      'b.adoc': 'include::shared.adoc[]\n',
      'shared.adoc': ':leveloffset: +1\n',
    };
    const headings = computeHeadingLevels(files['main.adoc'], 0, makeIncludeContext(files, 'main.adoc'));
    // == After at effective level 3: offset +2 (shared expanded once per path).
    expect(headings[0]?.effectiveLevel).toBe(3);
    expect(headings[0]?.beyondMax).toBe(false);
  });

  test('a file included twice as direct siblings accumulates its persisting leveloffset each time', () => {
    // main includes shared TWICE; shared sets :leveloffset: +1 (persists). Ground truth (real
    // Asciidoctor): A after the first include is <h3> (offset +1); B after the second is <h4> (offset
    // +2). Each occurrence is expanded, so the offset accumulates rather than being counted once.
    const files = {
      'main.adoc': 'include::shared.adoc[]\n\n== A\n\ninclude::shared.adoc[]\n\n== B\n',
      'shared.adoc': ':leveloffset: +1\n',
    };
    const headings = computeHeadingLevels(files['main.adoc'], 0, makeIncludeContext(files, 'main.adoc'));
    expect(headings.find((h) => h.line === 3)?.effectiveLevel).toBe(2); // == A → offset +1
    expect(headings.find((h) => h.line === 7)?.effectiveLevel).toBe(3); // == B → offset +2
  });

  test('attribute-form :leveloffset: from an included file shifts headings in the parent', () => {
    const files = {
      'main.adoc': 'include::child.adoc[]\n== After Include\n',
      'child.adoc': ':leveloffset: +1\n== In Child\n',
    };
    const headings = computeHeadingLevels(files['main.adoc'], 0, makeIncludeContext(files, 'main.adoc'));
    // == After Include: raw level 1, child set :leveloffset: +1 (attribute form), so effective = 1 + 1 = 2
    const afterHeading = headings.find((heading) => !heading.beyondMax);
    expect(afterHeading?.effectiveLevel).toBe(2);
  });

  test('leveloffset= option form does NOT shift headings in the parent (scoped)', () => {
    const files = {
      'main.adoc': 'include::child.adoc[leveloffset=+1]\n== After Include\n',
      'child.adoc': '== In Child\n',
    };
    const headings = computeHeadingLevels(files['main.adoc'], 0, makeIncludeContext(files, 'main.adoc'));
    // Option form is scoped: == After Include stays at effective level 1
    const afterHeading = headings[0];
    expect(afterHeading?.effectiveLevel).toBe(1);
  });

  test('without includeContext, include lines are ignored (backward compat)', () => {
    const document = 'include::child.adoc[]\n== After Include\n';
    const headings = computeHeadingLevels(document, 0);
    expect(headings[0]?.effectiveLevel).toBe(1);
  });
});

// R2 — the editor must gate conditional includes against the SAME attribute state the preview
// (effectiveLevelOffset + the assembler) uses, so their effective heading levels never diverge. The
// gating seed carries the render intrinsics + the open file's inherited attributes; an include gated
// by an attribute that lives ONLY in that seed (not written in the open file) must still be walked.
// This pins the previous `EMPTY_ATTRS` divergence, where the editor evaluated gating against a
// constant empty map and so silently dropped the offset from an intrinsic/inherited-guarded include.
describe('computeHeadingLevels gates includes against the real attribute seed (R2 parity)', () => {
  const files = {
    'main.adoc': 'ifdef::flavor[]\ninclude::shifter.adoc[]\nendif::[]\n== After\n',
    'shifter.adoc': ':leveloffset: +2\n',
  };
  const contextWithSeed = (seed?: ReadonlyMap<string, string>): IncludeResolutionContext => ({
    ...makeIncludeContext(files, 'main.adoc'),
    seedAttributes: seed,
  });

  test('an include guarded by a SEEDED attribute contributes its persisted leveloffset', () => {
    const headings = computeHeadingLevels(files['main.adoc'], 0, contextWithSeed(new Map([['flavor', '']])));
    // ifdef::flavor[] active (flavor in seed) → shifter's :leveloffset: +2 persists → == After = 1 + 2.
    expect(headings.find((h) => !h.beyondMax)?.effectiveLevel ?? headings[0]?.effectiveLevel).toBe(3);
  });

  test('an include on the line of its condition shifts as the same region would', () => {
    const content = 'ifdef::flavor[include::shifter.adoc[]]\n== After\n';
    const levels = (seed?: ReadonlyMap<string, string>) =>
      computeHeadingLevels(content, 0, contextWithSeed(seed)).map(({ effectiveLevel }) => effectiveLevel);
    expect(levels(new Map([['flavor', '']]))).toEqual([3]);
    expect(levels()).toEqual([1]);
  });

  test('the same include with the attribute UNSET does not shift (gated off)', () => {
    const headings = computeHeadingLevels(files['main.adoc'], 0, contextWithSeed());
    // flavor undefined → ifdef inactive → include skipped → == After stays at level 1.
    expect(headings[0]?.effectiveLevel).toBe(1);
  });
});

describe('computeHeadingLevels decides doctype regions by the document\'s doctype, as the preview does', () => {
  test('a header doctype book opens a doctype-book region the seed does not name', () => {
    const files = {
      'main.adoc': '= Book\n:doctype: book\n\nifdef::doctype-book[]\ninclude::shifter.adoc[]\nendif::[]\n\n== After\n',
      'shifter.adoc': ':leveloffset: +2\n',
    };
    const context: IncludeResolutionContext = {
      ...makeIncludeContext(files, 'main.adoc'),
      seedAttributes: new Map([['doctype', 'article'], ['doctype-article', '']]),
    };
    const after = computeHeadingLevels(files['main.adoc'], 0, context).at(-1);
    expect(after?.effectiveLevel).toBe(3);
  });
});

describe('computeHeadingLevels reads nothing from a region the HTML preview skips', () => {
  const html = new Map([['backend-html5', ''], ['basebackend-html', '']]);

  test('a :leveloffset: there moves no heading below it, in a file with no include', () => {
    const headings = computeHeadingLevels('ifdef::backend-pdf[]\n:leveloffset: +1\nendif::[]\n\n== After\n', 0, undefined, html);
    expect(headings.at(-1)?.effectiveLevel).toBe(1);
  });

  test('a :leveloffset: in a region the HTML preview keeps moves the headings below it', () => {
    const headings = computeHeadingLevels('ifdef::backend-html5[]\n:leveloffset: +1\nendif::[]\n\n== After\n', 0, undefined, html);
    expect(headings.at(-1)?.effectiveLevel).toBe(2);
  });

  test('a region opened by a render option the caller decides regions with counts', () => {
    const text = 'ifeval::["{doctype}" == "book"]\n:leveloffset: +1\nendif::[]\n\n== After\n';
    expect(computeHeadingLevels(text, 0, undefined, new Map([...html, ['doctype', 'book']])).at(-1)?.effectiveLevel).toBe(2);
  });

  test('with nothing saying how the render decides regions, every region counts', () => {
    const headings = computeHeadingLevels('ifdef::backend-pdf[]\n:leveloffset: +1\nendif::[]\n\n== After\n');
    expect(headings.at(-1)?.effectiveLevel).toBe(2);
  });

  test('an attribute set there opens no later region', () => {
    const files = {
      'main.adoc': 'ifdef::backend-pdf[]\n:chapters:\nendif::[]\n\nifdef::chapters[]\ninclude::shifter.adoc[]\nendif::[]\n\n== After\n',
      'shifter.adoc': ':leveloffset: +2\n',
    };
    const context: IncludeResolutionContext = { ...makeIncludeContext(files, 'main.adoc'), seedAttributes: html };
    expect(computeHeadingLevels(files['main.adoc'], 0, context).at(-1)?.effectiveLevel).toBe(1);
  });
});

// Editor open-file walk must match the verbatim-aware preview (documentOrderEvents) walk.
describe('computeHeadingLevels open-file walk matches the preview', () => {
  // #2 — an attribute entry INSIDE a verbatim (listing) block is literal sample text; it must not enter
  // the gating state. Ground truth (real Asciidoctor S6): After stays h2 (level 1).
  test('an attribute set inside a listing block does NOT gate a later include', () => {
    const files = {
      'main.adoc': '----\n:flavor: x\n----\n\nifdef::flavor[]\ninclude::shifter.adoc[]\nendif::[]\n\n== After\n',
      'shifter.adoc': ':leveloffset: +2\n',
    };
    const headings = computeHeadingLevels(files['main.adoc'], 0, makeIncludeContext(files, 'main.adoc'));
    // flavor is inside the code block → ifdef inactive → shifter skipped → == After at level 1.
    expect(headings.find((h) => !h.beyondMax)?.effectiveLevel ?? headings[0]?.effectiveLevel).toBe(1);
  });

  test('an attribute entry in the middle of a paragraph does NOT gate a later include', () => {
    const files = {
      'main.adoc': 'Intro\n\nText\n:flavor: x\n\nifdef::flavor[]\ninclude::shifter.adoc[]\nendif::[]\n\n== After\n',
      'shifter.adoc': ':leveloffset: +2\n',
    };
    const headings = computeHeadingLevels(files['main.adoc'], 0, makeIncludeContext(files, 'main.adoc'));
    expect(headings.map((heading) => heading.effectiveLevel)).toEqual([1]);
  });

  test('an attribute entry in a file included with a level right under a paragraph line of an example still counts, unshifted', () => {
    const files = {
      'main.adoc': 'Intro\n\n====\nText\ninclude::flag.adoc[leveloffset=+1]\n====\n\nifdef::flag[]\ninclude::shifter.adoc[]\nendif::[]\n\n== After\n',
      'flag.adoc': ':flag:\n',
      'shifter.adoc': ':leveloffset: +2\n',
    };
    const headings = computeHeadingLevels(files['main.adoc'], 0, makeIncludeContext(files, 'main.adoc'));
    expect(headings.map((heading) => heading.effectiveLevel)).toEqual([3]);
  });

  test('a level offset in a paragraph of an example shifts no heading below it', () => {
    const headings = computeHeadingLevels('Intro\n\n====\nText\n:leveloffset: 1\n====\n\n== After\n');
    expect(headings.map((heading) => heading.effectiveLevel)).toEqual([1]);
  });

  test('an attribute entry in a file included right under a paragraph line of an example shifts no heading', () => {
    const files = {
      'main.adoc': 'Intro\n\n====\nText\ninclude::shifter.adoc[]\n====\n\n== After\n',
      'shifter.adoc': ':leveloffset: +2\n',
    };
    const headings = computeHeadingLevels(files['main.adoc'], 0, makeIncludeContext(files, 'main.adoc'));
    expect(headings.map((heading) => heading.effectiveLevel)).toEqual([1]);
  });

  test('a conditional directive inside a listing block opens a gating region, as the preprocessor reads it', () => {
    // Asciidoctor's preprocessor reads directives before any block, a listing's lines included: real
    // Asciidoctor 4.0.8 reports this `ifdef` as unterminated and renders nothing after it. So the
    // include below it is gated off and `:leveloffset: +2` never applies.
    const files = {
      'main.adoc': '----\nifdef::env-github[]\n----\n\ninclude::shifter.adoc[]\n\n== After\n',
      'shifter.adoc': ':leveloffset: +2\n',
    };
    const headings = computeHeadingLevels(files['main.adoc'], 0, makeIncludeContext(files, 'main.adoc'));
    expect(headings.find((h) => !h.beyondMax)?.effectiveLevel ?? headings[0]?.effectiveLevel).toBe(1);
  });

  // #3 — an attribute DEFINED in a `leveloffset=` option include persists and can gate a later include
  // (the option scopes only the OFFSET, not other attributes). Ground truth (real Asciidoctor S5):
  // After = h5 → effective level 4 (offset 3 from the ifdef-gated shifter).
  test('an attribute from a leveloffset= option include gates a later include (offset persists)', () => {
    const files = {
      'main.adoc': 'include::setup.adoc[leveloffset=+1]\n\nifdef::feature[]\ninclude::shifter.adoc[]\nendif::[]\n\n== After\n',
      'setup.adoc': ':feature:\n',
      'shifter.adoc': ':leveloffset: +3\n',
    };
    const headings = computeHeadingLevels(files['main.adoc'], 0, makeIncludeContext(files, 'main.adoc'));
    expect(headings.find((h) => !h.beyondMax && h.line >= 6)?.effectiveLevel ?? headings.at(-1)?.effectiveLevel).toBe(4);
  });
});

// A STRUCTURAL delimited block (example `====`, open `--`, sidebar `****`, quote `____`, table `|===`)
// is NOT verbatim: the preprocessor still folds attribute entries, evaluates conditionals, and expands
// includes inside it, and an attribute-form `:leveloffset:` set inside persists AFTER the block. Only a
// VERBATIM fence (listing `----`, literal `....`, passthrough `++++`, comment `////`) makes its body
// literal. The editor walk must match the shared engine's `verbatimRanges` (which excludes only verbatim
// fences) — otherwise its heading levels diverge from the preview. All levels below are real-Asciidoctor
// ground truth.
describe('computeHeadingLevels processes directives inside structural (non-verbatim) blocks', () => {
  test('a :leveloffset: set inside an open block persists after the block', () => {
    // Ground truth: `== After` → <h4> (effective level 3). No includeContext needed — the leveloffset
    // entry is resolved directly, and the open-block body must not be treated as literal.
    const infos = computeHeadingLevels('= Doc\n\n--\n:leveloffset: +2\n--\n\n== After\n');
    const after = infos.find((info) => info.rawLevel === 1);
    expect(after?.effectiveLevel).toBe(3);
  });

  test('a :leveloffset: set inside an example block persists after the block', () => {
    const infos = computeHeadingLevels('= Doc\n\n====\n:leveloffset: +2\n====\n\n== After\n');
    expect(infos.find((info) => info.rawLevel === 1)?.effectiveLevel).toBe(3);
  });

  test('the SAME entry inside a verbatim listing block stays literal (does NOT persist)', () => {
    // Contrast: a `----` fence is verbatim, so `:leveloffset: +2` inside is sample text → == After
    // stays at effective level 1 (<h2>). Ground truth (real Asciidoctor).
    const infos = computeHeadingLevels('= Doc\n\n----\n:leveloffset: +2\n----\n\n== After\n');
    expect(infos.find((info) => info.rawLevel === 1)?.effectiveLevel).toBe(1);
  });

  test('an include inside an example block that sets a persisting :leveloffset: shifts later headings', () => {
    // Ground truth: `== After` → <h4> (effective level 3): the include is expanded inside the example
    // block and its :leveloffset: +2 persists after the block.
    const files = {
      'main.adoc': '= Doc\n\n====\ninclude::shifter.adoc[]\n====\n\n== After\n',
      'shifter.adoc': ':leveloffset: +2\n',
    };
    const headings = computeHeadingLevels(files['main.adoc'], 0, makeIncludeContext(files, 'main.adoc'));
    expect(headings.find((h) => h.rawLevel === 1)?.effectiveLevel).toBe(3);
  });

  test('an attribute set inside an open block gates a later ifdef-wrapped include', () => {
    // Ground truth: `== After` → <h4> (effective level 3): `:flavor:` defined inside the open block is
    // in scope, so ifdef::flavor[] is active and shifter's :leveloffset: +2 persists.
    const files = {
      'main.adoc': '= Doc\n\n--\n:flavor: x\n--\n\nifdef::flavor[]\ninclude::shifter.adoc[]\nendif::[]\n\n== After\n',
      'shifter.adoc': ':leveloffset: +2\n',
    };
    const headings = computeHeadingLevels(files['main.adoc'], 0, makeIncludeContext(files, 'main.adoc'));
    expect(headings.find((h) => h.rawLevel === 1)?.effectiveLevel).toBe(3);
  });

  test('a verbatim listing NESTED in an example block stays literal (its include is not expanded)', () => {
    // A `----` fence inside a `====` example is a code sample: the include it shows must NOT be walked,
    // even though the surrounding example block IS processed. Ground truth (real Asciidoctor): == After
    // stays at effective level 1 (<h2>) because shifter's :leveloffset: +3 never takes effect.
    const files = {
      'main.adoc': '====\nSample:\n----\ninclude::shifter.adoc[]\n----\n====\n\n== After\n',
      'shifter.adoc': ':leveloffset: +3\n',
    };
    const headings = computeHeadingLevels(files['main.adoc'], 0, makeIncludeContext(files, 'main.adoc'));
    expect(headings.find((h) => h.rawLevel === 1)?.effectiveLevel).toBe(1);
  });

  test('a heading INSIDE an open block is not recognised as a section', () => {
    // A `==` line inside a delimited block is block content, not a section — no heading is emitted for
    // it (matches Asciidoctor). Only `== After` (below the closed block) is a heading.
    const infos = computeHeadingLevels('--\n== Inside\n--\n\n== After\n');
    expect(infos.map((info) => info.line)).toEqual([5]);
  });
});

describe('a heading under an attribute line glued to the text above', () => {
  test('is one below a paragraph, as the grammar reads it', () => {
    expect(computeHeadingLevels('Prose line\n[[sec]]\n== Real\n\ntext').map((info) => info.line)).toEqual([3]);
    expect(computeHeadingLevels('Prose line\n[discrete]\n== Real\n')[0].discrete).toBe(true);
  });

  test('is the text of a list item', () => {
    expect(computeHeadingLevels('* item\n[[sec]]\n== Text\n')).toEqual([]);
  });
});

describe('Markdown and two-line titles', () => {
  test('are headings at their level', () => {
    const infos = computeHeadingLevels('## Md\n\ntext\n\nTwo\n---\n\nThree\n~~~~~\n\n[discrete]\nFour\n----\n');
    expect(infos.map(({ line, rawLevel, underlined, discrete }) => [line, rawLevel, underlined === true, discrete])).toEqual([
      [1, 1, false, false], [5, 1, true, false], [8, 2, true, false], [12, 1, true, true],
    ]);
  });

  test('are text in a paragraph or a block, and an underline opens no listing', () => {
    expect(computeHeadingLevels('para\nTwo\n---\n')).toEqual([]);
    expect(computeHeadingLevels('====\nTwo\n---\n====\n')).toEqual([]);
    expect(computeHeadingLevels('Three\n-----\n\n== Next\n').map(({ line }) => line)).toEqual([1, 4]);
  });
});

describe('headings around fences and terms', () => {
  test.each([
    ['a listing right under a paragraph', 'A text line\n----\n== c\n----\n== H\n', [5]],
    ['a block right under an item', '* item\n====\n\n== in\n\n====\n', []],
    ['Markdown fenced code', '```ruby\n## k\n```\n## M\n', [4]],
    ['an attribute line right under a description', 'x:: y\n[.r]\n## M\n', [3]],
  ])('%s', (_label, source, lines) => {
    expect(computeHeadingLevels(source).map(({ line }) => line)).toEqual(lines);
  });
});

test.each(['|===', '|====', ',===', ',====', ':===', ':====', '!===', '!===='])('the headings around a table fenced with %s', (fence) => {
  expect(computeHeadingLevels(`== A\n\n${fence}\n|a |b\n\n== in\n${fence}\n== B\n`).map(({ line }) => line)).toEqual([1, 8]);
  expect(computeHeadingLevels(`${fence}\n|a\n\n${fence}=\n\n== in\n${fence}\n== B\n`).map(({ line }) => line)).toEqual([8]);
});

test.each([
  ['. num\nimage::a.png[]\n## M\n', []],
  ['x:: y\n.Title\n== H\n', []],
  ['* item\n+\n[.r]\n## M\n', []],
  ['* item\n+\n\nThree\n-----\n', []],
  ['* item\n+\n|===\n|a\n|===\nThree\n-----\n', []],
  ['x::\n\n== H\n', []],
  ['* item\n[discrete]\n== D\n=== Hh\n', [3]],
  ['x:: y\n* item\n[[id]]\n## M\n', [4]],
  ['* item\n\n== H\n', [3]],
  ['* item\n+\n\n\n== H\n', [5]],
  ['====\n----\n====\n== H\n', [4]],
])('a section title stands outside list items, and below a block that holds an open listing, in %j', (source, lines) => {
  expect(computeHeadingLevels(source).map(({ line }) => line)).toEqual(lines);
});

test.each([
  ['x::\n// c\n\n== H\n', [4]],
  ['x::\n\n// c\n== H\n', []],
  ['x:: y\n[.r]\n+\n\n== H\n', [5]],
  ['x:: y\n+\n+\n\n== H\n', [5]],
  ['* y\n+\n.T\n+\n\n== H\n', []],
  ['* item\n[discrete#x]\n== D\n', [3]],
  ['* item\n[discrete]\n[[id]]\n== D\n', [4]],
  ['* item\n[discrete]\nimage::a.png[]\n== D\n', []],
  ['* item\n\n== Using std:: things\n', []],
])('the titles outside the items of a list, in %j', (content, expected) => {
  expect(computeHeadingLevels(content).map(({ line }) => line)).toEqual(expected);
});

test.each([
  ['= Doc\n:ns: std::\n\n== Section\n', [1, 4]],
  ['[source,cpp]\nusing std::\n\n== Three\n', [4]],
  ['[verse]\nusing std::\n\n== Three\n', [4]],
  ['image::x.png[a:: b]\n== Two\n', [2]],
  ['.Using std::\nimage::x.png[]\n\n== Two\n', [4]],
  ['[quote]\nusing std::\n\n== Text\n', []],
  ['* item\n\n[source,cpp]\nusing std::\n\n== Three\n', [6]],
  ['x:: y\n[source,cpp]\nusing std::\n\n== Three\n', [5]],
  ['x:: y\n[.r]\nusing std::\n\n== Text\n', []],
  ['[verse]\n== Title\n\nterm::\n\n== Text\n', [2]],
  ['x:: y\n[source]\n* item\n\n[.lead]\nterm::\n\n== Text\n', []],
  ['[source]\n[quote]\nusing std::\n\n== Text\n', []],
  ['[source]\n[.lead]\nusing std::\n\n== Three\n', [5]],
  ['foo::x[a:: b]\n== Text\n', []],
])('a line that only looks like a list term opens no list, in %j', (content, expected) => {
  expect(computeHeadingLevels(content).map(({ line }) => line)).toEqual(expected);
});

test.each([
  ['ifndef::x[:leveloffset: 1]\n\n== H\n', 2],
  ['ifdef::x[:leveloffset: 1]\n\n== H\n', 1],
  ['ifndef::x[:x:]\n\nifdef::x[]\n:leveloffset: 1\nendif::[]\n\n== H\n', 2],
  ['Text\nifndef::x[:leveloffset: 1]\n\n== H\n', 1],
])('a level a conditional on one line sets counts when the render reads it, in %j', (content, level) => {
  expect(computeHeadingLevels(content, 0, undefined, new Map()).map(({ effectiveLevel }) => effectiveLevel)).toEqual([level]);
});

test.each([
  ['ifdef::x[]\n[source]\n----\nendif::[]\nifndef::x[]\n[source,ruby]\n----\nendif::[]\n== code\n----\n\n== H\n', [[12, 1]]],
  ['ifdef::x[]\n////\nendif::[]\n\n== A\n\nifdef::x[]\n////\nendif::[]\n\n== B\n', [[5, 1], [11, 1]]],
  ['ifdef::x[]\n////\nendif::[]\n\n:leveloffset: 1\n\n== A\n', [[7, 2]]],
  ['ifdef::x[]\n====\nendif::[]\nifndef::x[]\n****\nendif::[]\nText\n****\n\n== H\n', [[10, 1]]],
  ['ifdef::x[----]\nifndef::x[....]\n== code\n....\n\n== H\n', [[6, 1]]],
  ['----\nifdef::x[]\n----\nendif::[]\n== code\n----\n\n== H\n', [[8, 1]]],
  ['text\nifdef::x[]\n\nendif::[]\n== text\n\n== H\n', [[7, 1]]],
  ['ifdef::x[]\n== In\n\ntext\nendif::[]\n== H\n', [[2, 1], [6, 1]]],
  ['////\nifndef::x[////]\nnote\n////\n\n== H\n', [[6, 1]]],
  ['[comment]\n--\n:leveloffset: 1\n--\n\n== H\n', [[6, 1]]],
])('what a region the render skips holds moves no title below it, in %j', (content, expected) => {
  expect(computeHeadingLevels(content, 0, undefined, new Map()).map(({ line, effectiveLevel }) => [line, effectiveLevel])).toEqual(expected);
});

test('an include below a listing opened once per output moves the titles below it', () => {
  const content = 'ifdef::x[]\n----\nendif::[]\nifndef::x[]\n....\nendif::[]\ncode\n....\n\ninclude::child.adoc[]\n\n== H\n';
  const context = { fileId: 'main', getContent: () => ':leveloffset: +1\n', resolveInclude: () => 'child', seedAttributes: new Map<string, string>() };
  expect(computeHeadingLevels(content, 0, context).map(({ effectiveLevel }) => effectiveLevel)).toEqual([2]);
});

test.each([
  '====\n----\n====\n',
  '====\n////\n====\n',
  '====\n----\n====\n\nTitle One\n---------\n',
  '====\n----\n====\n\nTitle One\n---------\n\n////\nifdef::x[]\n////\n',
  'term::\n\nTitle One\n---------\ncode\n---------\n',
])('a level set below %j counts, as every block above it has ended', (above) => {
  const levels = computeHeadingLevels(`${above}\n:leveloffset: 1\n\n== After\n`, 0, undefined, new Map());
  expect(levels.at(-1)?.effectiveLevel).toBe(2);
});

/** The line and the effective level of each heading of a file, which may include `child.adoc` and that `sibling.adoc`. */
function levels(main: string, child?: string, sibling = ''): number[][] {
  const files = { 'main.adoc': main, 'child.adoc': child ?? '', 'sibling.adoc': sibling };
  return computeHeadingLevels(main, 0, child === undefined ? undefined : makeIncludeContext(files, 'main.adoc'))
    .map(({ line, effectiveLevel }) => [line, effectiveLevel]);
}

/** The lines of the headings of a file, which may include `child.adoc`. */
function titles(main: string, child = ''): number[] {
  return levels(main, child).map(([line]) => line);
}

describe('a level offset under a document header or a paragraph', () => {
  // Every expected level is what Asciidoctor renders.
  test.each([
    ['under the author', '= Doc\nAna Rita\n:leveloffset: +1\n\n== After\n', [[1, 0], [5, 2]]],
    ['right above a title, under the author and the revision', '= Doc\nAna Rita\nv1.0\n:leveloffset: +1\n== After\n', [[1, 0], [5, 2]]],
    ['under the header of a two-line title', 'Doc\n===\n:toc:\n// note\nAna Rita\n////\nx\n////\nv1.0\n:leveloffset: +1\n== After\n', [[1, 0], [11, 2]]],
    ['under a value that goes on over lines', '= Doc\nAna Rita\nv1.0\n:description: a \\\n  b \\\n  c\n:leveloffset: +1\n\n== After\n', [[1, 0], [9, 2]]],
    ['under the text of a term', 'term:: text\n:leveloffset: +1\n\n== After\n', [[4, 2]]],
    ['under the text of a later term', 'term:: text\nmore\nb:: text\n:toc:\n:leveloffset: +1\n\n== After\n', [[7, 2]]],
    ['under the second line of a term, where it is text', 'term:: text\nmore\n:leveloffset: +1\n\n== After\n', [[5, 1]]],
    ['under a line like a term in prose, where it is text', 'Text\na:: b\n:leveloffset: +1\n\n== After\n', [[5, 1]]],
    ['under a term with no text, where it is text', 'term::\n:leveloffset: +1\n\n== After\n', [[4, 1]]],
    ['in a source paragraph that begins like a term', '[source]\nstd:: x\n:leveloffset: +1\n\n== After\n', [[5, 1]]],
    ['under a path that ends in a backslash', ':dir: C:\\temp\\\n:leveloffset: +1\n== After\n', [[3, 2]]],
    ['under an unset entry of the header', '= Doc\nAna Rita\nv1.0\n:!toc:\n:leveloffset: +1\n== After\n', [[1, 0], [6, 2]]],
    ['under a lone plus in prose, where it is text', 'Text\n+\n:leveloffset: +1\n\n== After\n', [[5, 1]]],
    ['reset under the text of a term', ':leveloffset: +1\n\nterm:: text\n:leveloffset!:\n\n== After\n', [[6, 1]]],
    ['under prose, where it is text', 'Text\n:leveloffset: +1\n\n== After\n', [[4, 1]]],
    ['under prose below the header, where it is text', '= Doc\nAna Rita\nv1.0\nProse\n:leveloffset: +1\n\n== After\n', [[1, 0], [7, 1]]],
    ['under a paragraph with a region in it, where it is text', 'Text\nifdef::x[]\nmore\nendif::[]\n:leveloffset: +1\n\n== After\n', [[7, 1]]],
    ['under a list item, where it is text', '* item\n:leveloffset: +1\n\n== After\n', [[4, 1]]],
  ])('%s', (_label, source, expected) => {
    expect(levels(source)).toEqual(expected);
  });

  test.each([
    ['a blank line', '\n:leveloffset: +1\n', 2],
    ['prose and a blank line', 'more\n\n:leveloffset: +1\n', 2],
    ['a comment block', '////\nx\n////\n:leveloffset: +1\n', 2],
    ['an anchor', '[[a]]\n:leveloffset: +1\n', 2],
    ['a sibling that ends in a blank line', 'include::sibling.adoc[]\n:leveloffset: +1\n', 2],
    ['a part that ends in prose', 'more\n\nmore\n:leveloffset: +1\n', 1],
    ['nothing', ':leveloffset: +1\n', 1],
    ['prose', 'more\n:leveloffset: +1\n', 1],
  ])('in a file included right under prose, below %s', (_label, child, level) => {
    expect(levels('Text\ninclude::child.adoc[]\n\n== After\n', child, 'x\n\n')).toEqual([[4, level]]);
  });

  test('set back to none in a file included right under prose', () => {
    expect(levels(':leveloffset: +1\n\nText\ninclude::child.adoc[]\n\n== After\n', '\n:leveloffset: 0\n')).toEqual([[6, 1]]);
  });

  test('under prose that an include brings below a term, where it is text', () => {
    expect(levels('term:: text\ninclude::child.adoc[]\n:leveloffset: +1\n\n== After\n', 'more\n')).toEqual([[5, 1]]);
  });

  test('in a part of the file an include under prose does not take', () => {
    expect(levels('Text\ninclude::child.adoc[lines=1]\n\n== After\n', 'more\n\n:leveloffset: +1\n')).toEqual([[4, 1]]);
  });

  test('in a file included under the author', () => {
    expect(levels('= Doc\nAna Rita\ninclude::child.adoc[]\n\n== After\n', ':leveloffset: +1\n')).toEqual([[1, 0], [5, 2]]);
  });
});

test('an attribute under the author in a file that goes on with the header of another opens a region', () => {
  const files = { 'main.adoc': 'Ana Rita\n:flag:\n\nifdef::flag[]\ninclude::child.adoc[]\nendif::[]\n\n== After\n', 'child.adoc': ':leveloffset: +1\n' };
  expect(levels(files['main.adoc'], files['child.adoc'])).toEqual([[8, 2]]);
});

describe('a title right under a document header or an include in a paragraph', () => {
  test('is one below the author and the revision, but is itself the revision right under the author', () => {
    expect(titles('= Doc\nAna Rita\nv1.0\n== First\n')).toEqual([1, 4]);
    expect(titles('= Doc\nAna Rita\n:toc:\n== First\n\n== Next\n')).toEqual([1, 6]);
    expect(titles('= Doc\nAna Rita\n[[a]]\n== First\n')).toEqual([1, 4]);
    expect(titles('= Doc\n:!toc:\nAna Rita\n== First\n\n== Next\n')).toEqual([1, 6]);
    expect(titles('= Doc\n[[a]]\nProse\n== First\n')).toEqual([1]);
  });

  test('is text below prose under a title that is not the document title', () => {
    expect(titles('image::a.png[]\n\n= Part\nOne line\nmore\n== First\n')).toEqual([3]);
    expect(titles('[preface]\n= Part\nOne line\nmore\n== First\n')).toEqual([2]);
    expect(titles('[[top]]\n= Doc\nAna Rita\nv1.0\n== First\n')).toEqual([2, 5]);
    expect(titles('Intro\n\n= Part\nOne line\nv1.0\n== First\n')).toEqual([3]);
  });

  test.each([
    ['in prose', '', 'more\n', []],
    ['in a blank line', '', 'more\n\n', [3]],
    ['in an attribute entry past a blank line', '', '\n:x: y\n', [3]],
    ['with nothing in it', '', '', []],
    ['with a level of its own', 'leveloffset=+1', 'more\n', [3]],
  ])('below an include that ends %s', (_label, options, child, lines) => {
    expect(titles(`Text\ninclude::child.adoc[${options}]\n== After\n`, child)).toEqual(lines);
  });

  test('below a blank line that ends a list, though a value goes on above it', () => {
    expect(titles('* item\n[[a]]\n:a: b \\\n\n== After\n')).toEqual([5]);
  });

  test('below an include in the header that ends it', () => {
    expect(titles('= Doc\nAna Rita\ninclude::child.adoc[leveloffset=+1]\n== Two\n', '= One\n\ntext\n')).toEqual([1, 4]);
    expect(titles('= Doc\ninclude::child.adoc[]\nProse\nmore\n== Text\n', 'Intro\n\npara\n\n')).toEqual([1]);
    expect(titles('= Doc\ninclude::child.adoc[]\nAna Rita\nv1.0\n== First\n', ':toc:\n')).toEqual([1, 5]);
  });

  test('below a region that an entry stands above the end of', () => {
    expect(titles('ifdef::x[]\n:a: b \\\nendif::[]\n== First\ninclude::child.adoc[]\n')).toEqual([4]);
    expect(levels('ifdef::x[]\n:a: b \\\nendif::[]\n\n:leveloffset: +1\n\n== First\ninclude::child.adoc[]\n', '')).toEqual([[7, 2]]);
  });

  test('below an include in a list item that ends in a blank line', () => {
    expect(titles('* item\ninclude::child.adoc[]\n== After\n', 'more\n\n')).toEqual([3]);
  });
});

/** The line, the effective level and the title of each heading, with `draft` set above the file. */
const headings = (content: string, seed: ReadonlyMap<string, string> | undefined = new Map([['draft', '']])) => {
  const lines = content.split('\n');
  return computeHeadingLevels(content, 0, undefined, seed)
    .map((info) => [info.line, info.effectiveLevel, headingTitle(lines[info.line - 1], info)]);
};

describe('a heading that a conditional holds on its line', () => {
  test('is one where the condition holds, at the level in effect', () => {
    expect(headings(':leveloffset: +1\n\nifdef::draft[== Draft notes]\nifndef::draft[== Released]\n\n=== Sub\n')).toEqual([
      [3, 2, 'Draft notes'], [6, 3, 'Sub'],
    ]);
    expect(headings('ifdef::draft[Draft notes]\n-----------\n\n== Next\n')).toEqual([[1, 1, 'Draft notes'], [4, 1, 'Next']]);
  });

  test('counts either way when nothing says how the render decides', () => {
    const content = 'ifdef::draft[== Draft]\nifndef::draft[== Released]\n';
    expect(computeHeadingLevels(content).map(({ line, from }) => [line, from])).toEqual([[1, 0], [2, 23]]);
    expect(computeHeadingLevels('ifdef::draft[Draft version.]\n== One\n').map(({ line }) => line)).toEqual([2]);
  });

  test('stands where the line would without the condition', () => {
    expect(headings('Text\nifdef::draft[== No]\n\n* item\nifdef::draft[== No]\n\nifdef::draft[== Yes]\n')).toEqual([[7, 1, 'Yes']]);
    expect(headings('[discrete]\nifdef::draft[== Aside]\n')).toEqual([[2, 1, 'Aside']]);
    expect(headings('ifdef::draft[= Draft guide]\nifndef::draft[= Guide]\nAna Rita\nv1.0\n== First\n')).toEqual([[1, 0, 'Draft guide'], [5, 1, 'First']]);
  });

  test('is text under other text that its line brings, and none is where the condition fails', () => {
    expect(headings('ifdef::draft[Draft version.]\n== No\n\n== Yes\n')).toEqual([[4, 1, 'Yes']]);
    expect(headings('ifndef::draft[Final version.]\n== Yes\n')).toEqual([[2, 1, 'Yes']]);
  });
});
