/* @jest-environment jsdom */
import { flattenMermaidLabelTspans, solidifyMermaidColors } from '@/workers/shims/mermaid-svg';

/** Wrap fragment markup in a minimal SVG document so DOMParser accepts it as image/svg+xml. */
const svg = (inner: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;

/** The nested per-word tspan shape mermaid emits for a wrapped label (one row, two words). */
const nestedRow = svg(
  '<g class="label"><text text-anchor="middle">' +
    '<tspan class="text-outer-tspan row" x="0" y="-0.1em" dy="1.1em" text-anchor="middle">' +
    '<tspan class="text-inner-tspan">Square</tspan>' +
    ' ' +
    '<tspan class="text-inner-tspan">Rect</tspan>' +
    '</tspan></text></g>',
);

describe('flattenMermaidLabelTspans', () => {
  it('collapses a row of per-word inner tspans into a single spaced text run', () => {
    const out = flattenMermaidLabelTspans(nestedRow);

    // No inner per-word tspans survive — prawn-svg would have stacked them at the same x.
    expect(out).not.toContain('text-inner-tspan');
    // The row tspan remains and now carries the full label text, spaces intact.
    expect(out).toContain('Square Rect');
    // Exactly one tspan remains inside the <text> (the row), not three.
    const parsed = new DOMParser().parseFromString(out, 'image/svg+xml');
    const tspans = parsed.querySelectorAll('text tspan');
    expect(tspans).toHaveLength(1);
    expect(tspans[0].textContent).toBe('Square Rect');
  });

  it('preserves the row tspan positioning attributes', () => {
    const parsed = new DOMParser().parseFromString(
      flattenMermaidLabelTspans(nestedRow),
      'image/svg+xml',
    );
    const row = parsed.querySelector('text tspan');
    expect(row?.getAttribute('x')).toBe('0');
    expect(row?.getAttribute('dy')).toBe('1.1em');
    expect(row?.getAttribute('text-anchor')).toBe('middle');
  });

  it('keeps separate row tspans for a multi-line (wrapped) label so lines still stack', () => {
    const twoRows = svg(
      '<text>' +
        '<tspan class="text-outer-tspan row" x="0" dy="1.1em"><tspan class="text-inner-tspan">Do</tspan> <tspan class="text-inner-tspan">the</tspan></tspan>' +
        '<tspan class="text-outer-tspan row" x="0" dy="1.1em"><tspan class="text-inner-tspan">thing</tspan></tspan>' +
        '</text>',
    );
    const parsed = new DOMParser().parseFromString(
      flattenMermaidLabelTspans(twoRows),
      'image/svg+xml',
    );
    const rows = parsed.querySelectorAll('text > tspan');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toBe('Do the');
    expect(rows[1].textContent).toBe('thing');
    expect(parsed.querySelectorAll('.text-inner-tspan')).toHaveLength(0);
  });

  it('leaves an already-flat single-run label untouched', () => {
    const flat = svg('<text><tspan class="text-outer-tspan row" x="0">Circle</tspan></text>');
    expect(flattenMermaidLabelTspans(flat)).toContain('Circle');
    const parsed = new DOMParser().parseFromString(flattenMermaidLabelTspans(flat), 'image/svg+xml');
    expect(parsed.querySelectorAll('text tspan')).toHaveLength(1);
  });

  it('is a no-op for an SVG with no label tspans', () => {
    const plain = svg('<rect width="10" height="10"/><path d="M0 0L10 10"/>');
    expect(flattenMermaidLabelTspans(plain)).toContain('<rect');
  });

  it('returns the input unchanged when it cannot be parsed as SVG', () => {
    const broken = '<svg><text><tspan class="text-outer-tspan"';
    expect(flattenMermaidLabelTspans(broken)).toBe(broken);
  });
});

describe('solidifyMermaidColors', () => {
  it.each([
    ['a translucent fill, keeping its transparency', 'fill:rgba(232,232,232, 0.8)', 'fill:#e8e8e8;fill-opacity:0.8'],
    ['an opaque stroke with an alpha', 'stroke: rgba(185, 185, 185, 1) !important', 'stroke: #b9b9b9 !important;stroke-opacity:1 !important'],
    ['an alpha above one, as opaque', 'fill:rgba(255, 0, 0, 70)', 'fill:#ff0000;fill-opacity:1'],
    ['any other translucent colour, as it looks over white', 'color:rgba(232,232,232, 0.8)', 'color:#ededed'],
    ['a pale hue', 'fill:hsl(80, 100%, 96.2745098039%)', 'fill:#f9ffec'],
    ['a negative hue', 'fill:hsl(-120, 100%, 50%)', 'fill:#0000ff'],
    ['a translucent hue, keeping its transparency', 'fill:hsla(-120, 100%, 50%, 0.5)', 'fill:#0000ff;fill-opacity:0.5'],
    ['an alpha in percent', 'stroke:rgba(0, 0, 0, 25%)', 'stroke:#000000;stroke-opacity:0.25'],
  ])('writes %s in hexadecimal', (_label, declaration, written) => {
    expect(solidifyMermaidColors(svg(`<style>.edgeLabel rect{${declaration};}</style>`))).toBe(
      svg(`<style>.edgeLabel rect{${written};}</style>`),
    );
  });

  it('writes a colour in an attribute, and leaves one a label names', () => {
    expect(solidifyMermaidColors(svg('<rect fill="rgba(0, 0, 0, 0.5)"/><text>overlay: rgba(0, 0, 0, 0.5) or hsl(0, 100%, 50%)</text>'))).toBe(
      svg('<rect fill="#000000" fill-opacity="0.5"/><text>overlay: rgba(0, 0, 0, 0.5) or hsl(0, 100%, 50%)</text>'),
    );
  });

  it('multiplies an attribute colour\'s alpha into the opacity the tag already has', () => {
    expect(solidifyMermaidColors(svg('<rect fill="rgba(1, 2, 3, 0.5)" fill-opacity="0.8" stroke="hsla(0, 100%, 50%, 1)"/>'))).toBe(
      svg('<rect fill="#010203" fill-opacity="0.4" stroke="#ff0000" stroke-opacity="1"/>'),
    );
  });

  it.each(['#e8e8e8', 'rgb(1, 2, 3)', 'transparent', 'rgba(var(--ink), 0.5)', 'hsl(var(--ink))'])('leaves %s as it is', (color) => {
    const markup = svg(`<rect fill="${color}"/>`);
    expect(solidifyMermaidColors(markup)).toBe(markup);
  });
});
