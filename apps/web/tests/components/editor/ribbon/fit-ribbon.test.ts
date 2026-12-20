import { fitRibbon, lineCut, type FitItem, type FitOptions } from '@/components/editor/ribbon/fit-ribbon';

/** A tool 100 px wide with its name, 30 px without. */
function tool(id: string, nameRank: number | undefined, keepRank: number | undefined): FitItem {
  return { id, nameRank, keepRank, named: 100, bare: 30 };
}

const ONE_ROW: Omit<FitOptions, 'available'> = { rows: 1, gap: 0, groupGap: 0, moreWidth: 30 };
const GROUPS: FitItem[][] = [
  [tool('heading', 9, 100)],
  [tool('bold', undefined, 99), tool('italic', undefined, 98)],
  [tool('ordered', 3, 92), tool('unordered', 3, 95), tool('checklist', 3, 70)],
  [tool('link', 4, 94)],
];

function fit(available: number, options = ONE_ROW, groups = GROUPS) {
  return Object.fromEntries(fitRibbon(groups, { ...options, available }));
}

describe('fitRibbon', () => {
  test('shows every name that has a rank when there is room', () => {
    expect(fit(1000)).toEqual({
      heading: 'named', bold: 'bare', italic: 'bare', ordered: 'named', unordered: 'named', checklist: 'named', link: 'named',
    });
  });

  test('drops the lowest name rank first, a whole rank at a time', () => {
    // 100 + 60 + 300 + 100 = 560 named; dropping the lists' rank (3) saves 210.
    expect(fit(500)).toMatchObject({ ordered: 'bare', unordered: 'bare', checklist: 'bare', link: 'named', heading: 'named' });
  });

  test('drops every name before moving any tool into More', () => {
    // All bare: 30 * 7 = 210.
    const result = fit(215);
    expect(Object.values(result)).not.toContain('more');
    expect(Object.values(result)).not.toContain('named');
  });

  test('then moves the least kept tools into More, leaving room for the More button', () => {
    // 7 bare = 210 > 200; moving checklist (70) gives 180 + 30 for More = 210, still over; then ordered (92): 150 + 30.
    expect(fit(200)).toMatchObject({ checklist: 'more', ordered: 'more', unordered: 'bare', bold: 'bare' });
  });

  test('gives names back once tools have moved, while they fit', () => {
    // At 300, all bare (210) fits, so the heading (rank 9, +70) comes back: 280.
    expect(fit(300)).toMatchObject({ heading: 'named', link: 'bare' });
  });

  test('never moves a tool without a keep rank', () => {
    const groups = [[{ id: 'tab', named: 100, bare: 100 }], [tool('x', undefined, 1)]];
    expect(fit(50, ONE_ROW, groups)).toEqual({ tab: 'bare', x: 'more' });
  });

  test('fits a group in two lines when the layout has two rows', () => {
    // Two rows: the lists group takes two lines (200 wide named), so everything fits in 100 + 30 + 200 + 100.
    const result = fit(430, { ...ONE_ROW, rows: 2 });
    expect(Object.values(result)).not.toContain('more');
    expect(result.ordered).toBe('named');
    expect(fit(429, { ...ONE_ROW, rows: 2 }).ordered).toBe('bare');
  });

  test('counts the gaps between tools and between groups', () => {
    const groups = [[tool('a', undefined, 1), tool('b', undefined, 2)], [tool('c', undefined, 3)]];
    const options = { rows: 1, gap: 2, groupGap: 9, moreWidth: 30 } as const;
    expect(Object.values(fit(30 + 2 + 30 + 9 + 30, options, groups))).not.toContain('more');
    expect(fit(30 + 2 + 30 + 9 + 30 - 1, options, groups).a).toBe('more');
  });
});

describe('lineCut', () => {
  test('splits a group into two lines of the most even width', () => {
    expect(lineCut([10, 10, 10, 10], 0)).toBe(2);
    expect(lineCut([60, 10, 10, 10, 30], 0)).toBe(1);
    expect(lineCut([30, 10, 10, 10, 60], 0)).toBe(4);
    expect(lineCut([10], 0)).toBe(1);
  });
});
