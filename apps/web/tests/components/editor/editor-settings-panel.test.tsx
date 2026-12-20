import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { EditorSettingsPanel } from '@/components/editor/editor-settings-panel';
import { FONT_SIZE_MAX } from '@/lib/editor-config';

let capturedOnValueChange: ((v: string) => void) | undefined;
let capturedOnOpenChange: ((open: boolean) => void) | undefined;

jest.mock('@radix-ui/react-select', () => ({
  Root: ({ children, value, onValueChange, onOpenChange }: { children: React.ReactNode; onValueChange?: (v: string) => void; onOpenChange?: (open: boolean) => void; value: string }) => {
    capturedOnValueChange = onValueChange;
    capturedOnOpenChange = onOpenChange;
    return <div data-testid="select-root" data-value={value}>{children}</div>;
  },
  Trigger: ({ children }: { children: React.ReactNode }) =>
    <button data-testid="select-trigger" onClick={() => capturedOnOpenChange?.(true)}>{children}</button>,
  Value: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Content: ({ children }: { children: React.ReactNode }) => <div data-testid="select-content">{children}</div>,
  Item: ({ children, value }: { children: React.ReactNode; value: string }) =>
    <button onClick={() => capturedOnValueChange?.(value)} data-value={value} data-testid={`select-item-${value}`}>{children}</button>,
  Portal: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  Icon: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Viewport: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ItemText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  ItemIndicator: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

describe('EditorSettingsPanel', () => {
  const mockSetFontSize = jest.fn();
  const mockSetTheme = jest.fn();

  beforeEach(() => {
    mockSetFontSize.mockReset();
    mockSetTheme.mockReset();
  });

  test('renders font size stepper showing current value', () => {
    render(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
      />
    );
    expect(screen.getByDisplayValue('14')).toBeInTheDocument();
  });

  test('incrementing calls setFontSize with +1', () => {
    render(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /increase|increment|\+/i }));
    expect(mockSetFontSize).toHaveBeenCalledWith(15);
  });

  test('decrementing calls setFontSize with -1', () => {
    render(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /decrease|decrement|-/i }));
    expect(mockSetFontSize).toHaveBeenCalledWith(13);
  });

  test('theme select renders both theme options', () => {
    render(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
      />
    );
    fireEvent.click(screen.getByTestId('select-trigger'));
    const options = within(screen.getByTestId('select-content'));
    expect(options.getByText(/default/i)).toBeInTheDocument();
    expect(options.getByText(/high.contrast/i)).toBeInTheDocument();
  });

  test('all controls are keyboard-accessible', () => {
    render(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
      />
    );
    const controls = screen.getAllByRole('button');
    for (const ctrl of controls) {
      expect(ctrl).not.toHaveAttribute('tabindex', '-1');
    }
  });

  test('onChange on font size input calls setFontSize for a valid value', () => {
    render(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
      />
    );
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '18' } });
    expect(mockSetFontSize).toHaveBeenCalledWith(18);
  });

  test('steps the font size with ArrowUp and ArrowDown, and not past the largest size', () => {
    const { rerender } = render(<EditorSettingsPanel fontSize={14} theme="default" setFontSize={mockSetFontSize} setTheme={mockSetTheme} />);
    const field = screen.getByRole('spinbutton', { name: 'Font size' });
    fireEvent.keyDown(field, { key: 'ArrowUp' });
    expect(mockSetFontSize).toHaveBeenLastCalledWith(15);
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    expect(mockSetFontSize).toHaveBeenLastCalledWith(13);
    mockSetFontSize.mockClear();
    rerender(<EditorSettingsPanel fontSize={FONT_SIZE_MAX} theme="default" setFontSize={mockSetFontSize} setTheme={mockSetTheme} />);
    fireEvent.keyDown(field, { key: 'ArrowUp' });
    expect(mockSetFontSize).not.toHaveBeenCalled();
  });

  test('onChange on font size input does not call setFontSize for an out-of-range value', () => {
    render(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
      />
    );
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '1' } });
    expect(mockSetFontSize).not.toHaveBeenCalled();
  });

  test('selecting a valid theme calls setTheme', () => {
    render(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
      />
    );
    fireEvent.click(screen.getByTestId('select-trigger'));
    fireEvent.click(screen.getByTestId('select-item-dracula'));
    expect(mockSetTheme).toHaveBeenCalledWith('dracula');
  });

  test('selecting an invalid theme value does not call setTheme', () => {
    render(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
      />
    );
    capturedOnValueChange?.('not-a-valid-theme');
    expect(mockSetTheme).not.toHaveBeenCalled();
  });

  // Soft-wrap toggle
  test('soft-wrap toggle renders after theme selector', () => {
    const mockSetSoftWrap = jest.fn();
    render(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
        softWrap={true}
        setSoftWrap={mockSetSoftWrap}
      />
    );
    expect(screen.getByLabelText(/soft wrap/i)).toBeInTheDocument();
  });

  test('clicking soft-wrap toggle fires setSoftWrap callback', () => {
    const mockSetSoftWrap = jest.fn();
    render(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
        softWrap={true}
        setSoftWrap={mockSetSoftWrap}
      />
    );
    fireEvent.click(screen.getByLabelText(/soft wrap/i));
    expect(mockSetSoftWrap).toHaveBeenCalledWith(false);
  });

  // Text-preview (minimap) toggle
  test('text-preview toggle reflects the current value and is absent without a setter', () => {
    const { rerender } = render(
      <EditorSettingsPanel fontSize={14} theme="default" setFontSize={mockSetFontSize} setTheme={mockSetTheme} />
    );
    // No setter → no toggle rendered.
    expect(screen.queryByLabelText(/text preview/i)).not.toBeInTheDocument();

    rerender(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
        minimapEnabled
        setMinimapEnabled={jest.fn()}
      />
    );
    expect(screen.getByLabelText(/text preview/i)).toBeChecked();
  });

  test('clicking the text-preview toggle fires setMinimapEnabled with the negated value', () => {
    const mockSetMinimapEnabled = jest.fn();
    render(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
        minimapEnabled={false}
        setMinimapEnabled={mockSetMinimapEnabled}
      />
    );
    fireEvent.click(screen.getByLabelText(/text preview/i));
    expect(mockSetMinimapEnabled).toHaveBeenCalledWith(true);
  });

  // Blame toggle (a checkbox like its sibling toggles, shown only when blame is available)
  test('blame toggle is absent without a setter and reflects the checked state when present', () => {
    const { rerender } = render(
      <EditorSettingsPanel fontSize={14} theme="default" setFontSize={mockSetFontSize} setTheme={mockSetTheme} />
    );
    expect(screen.queryByRole('checkbox', { name: /blame/i })).not.toBeInTheDocument();

    rerender(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
        blameEnabled
        setBlameEnabled={jest.fn()}
      />
    );
    expect(screen.getByRole('checkbox', { name: /blame/i })).toBeChecked();
  });

  test('the blame toggle is the same kind of control as Soft Wrap and Text preview', () => {
    render(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
        softWrap
        setSoftWrap={jest.fn()}
        minimapEnabled
        setMinimapEnabled={jest.fn()}
        blameEnabled
        setBlameEnabled={jest.fn()}
      />
    );
    const toggles = screen.getAllByRole('checkbox').map((box) => box.closest('label')?.textContent?.trim());
    expect(toggles).toEqual(expect.arrayContaining(['Soft Wrap', 'Text preview', 'Blame']));
    expect(screen.queryByRole('button', { name: /blame/i })).not.toBeInTheDocument();
  });

  test('clicking the blame toggle fires setBlameEnabled with the negated value', () => {
    const mockSetBlameEnabled = jest.fn();
    render(
      <EditorSettingsPanel
        fontSize={14}
        theme="default"
        setFontSize={mockSetFontSize}
        setTheme={mockSetTheme}
        blameEnabled={false}
        setBlameEnabled={mockSetBlameEnabled}
      />
    );
    const toggle = screen.getByRole('checkbox', { name: /blame/i });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(mockSetBlameEnabled).toHaveBeenCalledWith(true);
  });
});
