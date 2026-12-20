import { hasToken, tokenAt, tokenize, tokensOfType } from './helpers/tokenize';

// Deferred inline-construct rework (grammar-tokens.md):
// narrow `inlineWord` and add dedicated tokens for inline passthrough, inline/biblio
// anchors, replacements, entities, code callouts, and the block-level thematic/page
// breaks — WITHOUT regressing existing emphasis / xref / attr-ref / prose tokenization.

describe('inline — passthrough (+x+)', () => {
  test('recognises +x+ as a Passthrough', () => {
    expect(hasToken('a +literal+ b\n', 'Passthrough')).toBe(true);
  });

  test('a lone + in arithmetic prose is NOT a passthrough', () => {
    expect(hasToken('1 + 2 = 3\n', 'Passthrough')).toBe(false);
    expect(tokensOfType('1 + 2 = 3\n', 'Paragraph')).toHaveLength(1);
  });

  test('a + immediately followed by a space does not open a passthrough', () => {
    expect(hasToken('x + y + z\n', 'Passthrough')).toBe(false);
  });
});

describe('inline — inline & bibliography anchors', () => {
  test('recognises [[id]] as an InlineAnchor', () => {
    expect(hasToken('text [[anchor-id]] more\n', 'InlineAnchor')).toBe(true);
  });

  test('recognises [[[ref]]] as a BiblioAnchor', () => {
    expect(hasToken('[[[biblio-ref]]] citation\n', 'BiblioAnchor')).toBe(true);
  });

  test('a single bracketed word [note] in prose is NOT an anchor', () => {
    expect(hasToken('see [note] here\n', 'InlineAnchor')).toBe(false);
    expect(hasToken('see [note] here\n', 'BiblioAnchor')).toBe(false);
  });
});

describe('inline — replacements & entities', () => {
  test.each(['(C)', '(R)', '(TM)'])('recognises %s as a Replacement', (mark) => {
    expect(hasToken(`Acme ${mark} brand\n`, 'Replacement')).toBe(true);
  });

  test('a function call f(x) is NOT a replacement', () => {
    expect(hasToken('call f(x) now\n', 'Replacement')).toBe(false);
  });

  test.each(['&amp;', '&#8217;'])('recognises %s as an Entity', (entity) => {
    expect(hasToken(`A ${entity} B\n`, 'Entity')).toBe(true);
  });

  test('a bare ampersand in Q&A is NOT an entity', () => {
    expect(hasToken('a Q&A session\n', 'Entity')).toBe(false);
  });
});

describe('inline — code callouts', () => {
  test('recognises <1> as a Callout', () => {
    expect(hasToken('puts x <1>\n', 'Callout')).toBe(true);
  });

  test('an xref <<intro>> is NOT a callout (and still tokenizes as CrossReference)', () => {
    expect(hasToken('see <<intro>>\n', 'Callout')).toBe(false);
    expect(hasToken('see <<intro>>\n', 'CrossReference')).toBe(true);
  });

  test('a less-than comparison a < b does not crash tokenization', () => {
    expect(tokensOfType('a < b\n', 'Paragraph')).toHaveLength(1);
  });
});

describe('inline — bare URLs', () => {
  test.each([
    'https://example.com',
    'http://example.com/path',
    'ftp://files.example.com',
    'irc://chat.example.com',
  ])('recognises %s as a Link', (url) => {
    expect(hasToken(`visit ${url} today\n`, 'Link')).toBe(true);
  });

  test('a bare URL is recognised at the very start of a line', () => {
    expect(hasToken('https://example.com is the site\n', 'Link')).toBe(true);
  });

  test('a word with a colon that is not a scheme is NOT a Link', () => {
    expect(hasToken('note:something here\n', 'Link')).toBe(false);
    expect(hasToken('the ratio is 3:45 today\n', 'Link')).toBe(false);
    expect(hasToken('plain https without scheme\n', 'Link')).toBe(false);
    expect(tokensOfType('note:something here\n', 'Paragraph')).toHaveLength(1);
  });
});

describe('inline — link/mailto/menu macros & mid-line macros', () => {
  test.each([
    'link:http://example.com[Site]',
    'mailto:a@b.com[Mail me]',
    'menu:File[Save]',
    'xref:other.adoc#sec[See]',
  ])('recognises mid-line %s as an InlineMacro', (macro) => {
    expect(hasToken(`text ${macro} more\n`, 'InlineMacro')).toBe(true);
  });

  test('a mid-line footnote:[…] tokenizes as a Footnote', () => {
    expect(hasToken('a claim footnote:[a source] here\n', 'Footnote')).toBe(true);
  });

  test('a colon word with no bracket args is NOT an inline macro', () => {
    expect(hasToken('the note:plain stays text\n', 'InlineMacro')).toBe(false);
    expect(tokensOfType('the note:plain stays text\n', 'Paragraph')).toHaveLength(1);
  });

  test('a block macro image::pic.png[] (double colon) is not an inline macro', () => {
    expect(hasToken('image::pic.png[]\n', 'InlineMacro')).toBe(false);
  });

  test('kbd:[x] stays a UiMacro (not swallowed by the generic inline-macro token)', () => {
    expect(hasToken('press kbd:[Esc] now\n', 'UiMacro')).toBe(true);
    expect(hasToken('press kbd:[Esc] now\n', 'InlineMacro')).toBe(false);
  });
});

describe('inline — UI & math macros', () => {
  test.each(['kbd:[Ctrl+S]', 'btn:[OK]'])('recognises %s as a UiMacro', (macro) => {
    expect(hasToken(`press ${macro} now\n`, 'UiMacro')).toBe(true);
  });

  test.each(['stem:[x^2]', String.raw`latexmath:[\sqrt{n}]`, 'asciimath:[a/b]'])(
    'recognises %s as an InlineStem',
    (macro) => {
      expect(hasToken(`see ${macro} here\n`, 'InlineStem')).toBe(true);
    },
  );

  test('a bare word "keyboard" is not a UiMacro', () => {
    expect(hasToken('keyboard layout\n', 'UiMacro')).toBe(false);
    expect(tokensOfType('keyboard layout\n', 'Paragraph')).toHaveLength(1);
  });

  test('kbd:[x] works at the very start of a line', () => {
    expect(hasToken('kbd:[Esc] cancels\n', 'UiMacro')).toBe(true);
  });
});

describe('inline — smart typographic quotes', () => {
  test('recognises a double curly quote "`x`" as a SmartQuote', () => {
    expect(hasToken('a "`quoted`" b\n', 'SmartQuote')).toBe(true);
  });

  test('recognises a single curly quote \'`x`\' as a SmartQuote', () => {
    expect(hasToken("a '`quoted`' b\n", 'SmartQuote')).toBe(true);
  });

  test('a plain double-quoted "hello" is NOT a SmartQuote', () => {
    expect(hasToken('say "hello" loud\n', 'SmartQuote')).toBe(false);
    expect(tokensOfType('say "hello" loud\n', 'Paragraph')).toHaveLength(1);
  });

  test("an apostrophe in don't does not start a SmartQuote and stays prose", () => {
    expect(hasToken("don't stop now\n", 'SmartQuote')).toBe(false);
    expect(tokensOfType("don't stop now\n", 'Paragraph')).toHaveLength(1);
    expect(tokensOfType("don't stop now\n", '⚠')).toHaveLength(0);
  });
});

describe('inline — hard line break', () => {
  test('a trailing " +" at end of a line is a HardBreak', () => {
    expect(hasToken('first line +\nsecond line\n', 'HardBreak')).toBe(true);
  });

  test('a mid-line " + " (arithmetic/spacing) is NOT a hard break', () => {
    expect(hasToken('a + b is math\n', 'HardBreak')).toBe(false);
    expect(tokensOfType('a + b is math\n', '⚠')).toHaveLength(0);
  });

  test('a trailing "+" with no preceding space is not a hard break', () => {
    expect(hasToken('c++\n', 'HardBreak')).toBe(false);
  });
});

describe('block — thematic & page breaks', () => {
  test("recognises ''' as a ThematicBreak", () => {
    expect(hasToken("'''\n", 'ThematicBreak')).toBe(true);
  });

  test('recognises <<< as a PageBreak', () => {
    expect(hasToken('<<<\n', 'PageBreak')).toBe(true);
  });

  test('a paragraph that merely contains <<< inline is not a PageBreak block', () => {
    expect(hasToken('text <<< more\n', 'PageBreak')).toBe(false);
  });
});

describe('inline rework — existing tokenization not regressed', () => {
  test('emphasis containing a narrowed char still spans the whole run', () => {
    // `*a+b*` — the `+` inside bold must not split the Bold node.
    expect(hasToken('*a+b*\n', 'Bold')).toBe(true);
    expect(tokenAt('*a+b*\n', 'Bold', 0)).toBe(true);
  });

  test('bold/italic/monospace/xref/attr-ref all still tokenize', () => {
    expect(hasToken('a *b* _i_ `c`\n', 'Bold')).toBe(true);
    expect(hasToken('a *b* _i_ `c`\n', 'Italic')).toBe(true);
    expect(hasToken('a *b* _i_ `c`\n', 'Monospace')).toBe(true);
    expect(hasToken('see <<intro>>\n', 'CrossReference')).toBe(true);
    expect(hasToken('v{version}\n', 'AttributeReference')).toBe(true);
  });

  test('plain prose with assorted punctuation remains a single Paragraph', () => {
    expect(tokensOfType('cost is 3 (each) & up + tax\n', 'Paragraph')).toHaveLength(1);
  });

  test.each([
    "'tis the season\n", // leading apostrophe, not a thematic break
    '<<intro>> opens a line\n', // xref at the very start of a line
    'a << b and c\n', // bare `<<` that never closes
    'use ++ carefully\n', // bare `++` with no inner
    'price (each) here\n', // unmatched parenthesis word
    'array[0] index\n', // single bracket in prose
  ])('tricky prose %j stays a single Paragraph (no parser error)', (source) => {
    expect(tokensOfType(source, 'Paragraph')).toHaveLength(1);
    expect(tokensOfType(source, '⚠')).toHaveLength(0); // Lezer's error-node name
  });
});

/** The source text of every node of a type, in document order. */
function textsOf(source: string, nodeName: string): string[] {
  return tokensOfType(source, nodeName).map((token) => source.slice(token.from, token.to));
}

describe('inline — spans reach across the lines of one paragraph, as Asciidoctor reads them', () => {
  test('bold, italic and code spans continue on the next line of the paragraph', () => {
    const source = 'Run `tidectl flow\nlist --sort lag` to see the *worst\nflows* first and _the\nrest_ later.\n';
    expect(textsOf(source, 'Monospace')).toEqual(['`tidectl flow\nlist --sort lag`']);
    expect(textsOf(source, 'Bold')).toEqual(['*worst\nflows*']);
    expect(textsOf(source, 'Italic')).toEqual(['_the\nrest_']);
  });

  test('a list item\'s span continues on the item\'s next line', () => {
    expect(textsOf('* a *b\nc* d\n', 'Bold')).toEqual(['*b\nc*']);
  });

  test.each([
    ['a blank line', 'a *b\n\nc* d\n'],
    ['a delimited block', 'a *b\n****\nc*\n****\n'],
    ['the next list item', '* a *b\n* c* d\n'],
    ['a block attribute line', 'a *b\n[source]\nc* d\n'],
  ])('no span reaches past %s', (_label, source) => {
    expect(hasToken(source, 'Bold')).toBe(false);
  });

  test('a block title is one line: its span ends with it', () => {
    expect(hasToken('.A *title\nnext* line\n', 'Bold')).toBe(false);
  });

  test('a long line of unclosed marks scans in linear time', () => {
    const source = `${'*x '.repeat(20_000)}\n`;
    const started = performance.now();
    tokenize(source);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('inline — a cross-reference needs its closing >> in the same paragraph', () => {
  test('a stray << leaves the following blocks alone', () => {
    const source = 'Shift with 1<<4 for sixteen.\n\n== Next\n\nA paragraph.\n\nSee <<next>>.\n';
    expect(textsOf(source, 'CrossReference')).toEqual(['<<next>>']);
    expect(hasToken(source, 'Heading1')).toBe(true);
  });

  test('a label wrapped onto the paragraph\'s next line still closes', () => {
    expect(textsOf('See <<a,the label\nmore>> here.\n', 'CrossReference')).toEqual(['<<a,the label\nmore>>']);
  });

  test('<< with no >> before the blank line is plain text', () => {
    expect(hasToken('a <<b c\n\nd>> e\n', 'CrossReference')).toBe(false);
  });
});

describe('inline — highlight, subscript and superscript need their closing mark', () => {
  test('a highlight follows the bold rules, a closer on a later line included', () => {
    expect(textsOf('a #mark# and a##b##c\n', 'Highlight')).toEqual(['#mark#', '##b##']);
    expect(textsOf('a #b\nc# d\n', 'Highlight')).toEqual(['#b\nc#']);
  });

  test.each(['Issue #42 is open.\n', 'C# or F# code\n'])('%j has no highlight', (source) => {
    expect(hasToken(source, 'Highlight')).toBe(false);
    expect(hasToken(source, '⚠')).toBe(false);
  });

  test('sub- and superscripts take no spaces, and may sit inside a word', () => {
    const source = 'H~2~O and x^2^ but ~5 min~ and a^b c^ and 2^10 for\n';
    expect(textsOf(source, 'Subscript')).toEqual(['~2~']);
    expect(textsOf(source, 'Superscript')).toEqual(['^2^']);
    expect(hasToken(source, '⚠')).toBe(false);
  });

  test('a lone ~ or ^ leaves the rest of the line plain text', () => {
    expect(hasToken('takes ~5 minutes\n', 'Subscript')).toBe(false);
    expect(hasToken('2^10 for sixteen\n', 'Superscript')).toBe(false);
    expect(hasToken('takes ~5 minutes\n', '⚠')).toBe(false);
  });
});

describe('block — callout lists', () => {
  test('each <1> or <.> line is an item of its own', () => {
    const source = '----\nputs 1 <1>\n----\n<1> loads the library\n<.> prints a number\n';
    expect(textsOf(source, 'CalloutListItem')).toEqual(['<1> loads the library\n', '<.> prints a number\n']);
  });

  test('a callout with no space after it is not a list item', () => {
    expect(hasToken('<1>: x\n', 'CalloutListItem')).toBe(false);
  });
});

describe('inline — passthroughs follow Asciidoctor\'s forms', () => {
  test('triple, double and spaced single passthroughs', () => {
    const source = 'Pass +++<b>x</b>+++ and ++Code++ and +literal x+ end.\n';
    expect(textsOf(source, 'Passthrough')).toEqual(['+++<b>x</b>+++', '++Code++', '+literal x+']);
  });

  test.each(['1 + 2 + 3\n', 'a+b+c\n', '+ a+\n'])('%j has no passthrough', (source) => {
    expect(hasToken(source, 'Passthrough')).toBe(false);
  });

  test('C++ twice on a line is a passthrough, as Asciidoctor renders it ("C and C")', () => {
    expect(textsOf('C++ and C++\n', 'Passthrough')).toEqual(['++ and C++']);
  });

  test('a ++++ passthrough block keeps its fences', () => {
    const tree = 'x\n\n++++\n<b>raw</b>\n++++\n';
    expect(hasToken(tree, 'PassthroughBlock')).toBe(true);
    expect(hasToken(tree, 'Passthrough')).toBe(false);
  });
});

describe('inline — a role in front of a formatting mark', () => {
  test('[.role] before bold, italic and code belongs to the span', () => {
    const source = 'A [.role]*bold role* and [.role]_x_ and [.role]`y` here.\n';
    expect(textsOf(source, 'Bold')).toEqual(['[.role]*bold role*']);
    expect(textsOf(source, 'Italic')).toEqual(['[.role]_x_']);
    expect(textsOf(source, 'Monospace')).toEqual(['[.role]`y`']);
  });
});

describe('inline — braces', () => {
  test('a counter is a reference, and a lone brace is text', () => {
    const source = 'Count {counter:item} and {counter2:x:1} and {1, 2, 3} here.\n';
    expect(textsOf(source, 'CounterReference')).toEqual(['{counter:item}', '{counter2:x:1}']);
    expect(hasToken(source, '⚠')).toBe(false);
  });
});
