import { render, screen } from '@testing-library/react';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { PRESSED_INDICATOR } from '@/components/ui/pressed-indicator';
import { placeBox, recordAnimations, setReducedMotion } from '../../helpers/motion';

const TABS = [
  { value: 'home', label: 'Home' },
  { value: 'insert', label: 'Insert' },
  { value: 'table', label: 'Table' },
] as const;

type Tab = (typeof TABS)[number]['value'];

/** Renders the row with laid-out boxes: the group at x=100, each tab 60 px wide. */
function renderLaidOut(value: Tab, layout: 'hug' | 'fill' = 'hug') {
  const view = render(<SegmentedControl label="Editor tabs" kind="tabs" options={TABS} value={value} onChange={jest.fn()} layout={layout} />);
  placeBox(screen.getByRole('tablist'), { left: 100, top: 0, width: 180, height: 32 });
  for (const [index, tab] of screen.getAllByRole('tab').entries()) placeBox(tab, { left: 100 + index * 60, top: 0, width: 60, height: 32 });
  return view;
}

describe('SegmentedControl sliding bar', () => {
  let animations: ReturnType<typeof recordAnimations>;
  beforeEach(() => {
    animations = recordAnimations();
  });
  afterEach(() => animations.restore());

  test('slides the bar from the option chosen before to the new one, along transforms only', () => {
    const { rerender } = renderLaidOut('home');
    rerender(<SegmentedControl label="Editor tabs" kind="tabs" options={TABS} value="table" onChange={jest.fn()} />);

    expect(animations.calls).toHaveLength(1);
    const [call] = animations.calls;
    expect(call.element).toBe(screen.getByTestId('segmented-sliding-bar'));
    expect(call.keyframes).toEqual([
      { transform: 'translateX(0px) scaleX(60)' },
      { transform: 'translateX(120px) scaleX(60)' },
    ]);
    // While the copy moves, the chosen tab's own bar is hidden so only one bar shows.
    expect(screen.getByRole('tab', { name: 'Table' })).toHaveClass('shadow-none');
    expect(screen.getByTestId('segmented-sliding-bar')).not.toHaveClass('invisible');
  });

  test('keeps the chosen option\'s own bar at rest', () => {
    renderLaidOut('insert');
    expect(screen.getByRole('tab', { name: 'Insert' })).toHaveClass(PRESSED_INDICATOR);
    expect(screen.getByTestId('segmented-sliding-bar')).toHaveClass('invisible');
  });

  test('does not slide under Reduce Motion', () => {
    const restore = setReducedMotion(true);
    const { rerender } = renderLaidOut('home');
    rerender(<SegmentedControl label="Editor tabs" kind="tabs" options={TABS} value="table" onChange={jest.fn()} />);
    expect(animations.calls).toHaveLength(0);
    expect(screen.getByRole('tab', { name: 'Table' })).toHaveClass(PRESSED_INDICATOR);
    restore();
  });

  test('does not slide on a full-width row, which can wrap', () => {
    const { rerender } = renderLaidOut('home', 'fill');
    rerender(<SegmentedControl label="Editor tabs" kind="tabs" options={TABS} value="table" onChange={jest.fn()} layout="fill" />);
    expect(animations.calls).toHaveLength(0);
  });

  test('does not slide when nothing has been laid out', () => {
    const { rerender } = render(<SegmentedControl label="Editor tabs" kind="tabs" options={TABS} value="home" onChange={jest.fn()} />);
    rerender(<SegmentedControl label="Editor tabs" kind="tabs" options={TABS} value="table" onChange={jest.fn()} />);
    expect(animations.calls).toHaveLength(0);
  });
});
