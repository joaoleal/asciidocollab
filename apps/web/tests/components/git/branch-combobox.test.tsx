import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { BranchCombobox } from '@/components/git/branch-combobox';

const BRANCHES = ['develop', 'feature/login', 'main', 'release/1.0'];

function Harness({
  allowCustom = false,
  initial = '',
  onChange,
}: {
  allowCustom?: boolean;
  initial?: string;
  onChange?: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <label htmlFor="branch">Branch</label>
      <BranchCombobox
        id="branch"
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange?.(next);
        }}
        options={BRANCHES}
        defaultOption="main"
        allowCustom={allowCustom}
      />
      <output data-testid="value">{value}</output>
    </>
  );
}

function input(): HTMLElement {
  return screen.getByRole('combobox', { name: 'Branch' });
}

function visibleOptions(): string[] {
  return screen.queryAllByRole('option').map((option) => option.dataset.value ?? '');
}

describe('BranchCombobox as a searchable select', () => {
  it('shows the selected branch and keeps the list closed until asked', () => {
    render(<Harness initial="main" />);

    expect(input()).toHaveValue('main');
    expect(input()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('selects the chosen branch\'s text on focus, so typing searches instead of appending to it', () => {
    render(<Harness initial="main" />);
    const field = input();
    if (!(field instanceof HTMLInputElement)) throw new Error('the combobox is not an input');

    fireEvent.focus(field);

    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe('main'.length);
  });

  it('keeps that selection through the mouse-up of the click that focused it, and only that one', () => {
    render(<Harness initial="main" />);

    fireEvent.focus(input());
    const focusingClickKept = !fireEvent.mouseUp(input());
    const laterClickKept = !fireEvent.mouseUp(input());

    expect(focusingClickKept).toBe(true);
    expect(laterClickKept).toBe(false);
  });

  it('lists every branch on focus, marking the default and the selection', () => {
    render(<Harness initial="main" />);

    fireEvent.focus(input());

    expect(input()).toHaveAttribute('aria-expanded', 'true');
    expect(visibleOptions()).toEqual(BRANCHES);
    expect(screen.getByRole('option', { name: /main/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('option', { name: /main/ })).toHaveTextContent('default');
  });

  it('filters the branches by what is typed, case-insensitively', () => {
    render(<Harness initial="main" />);

    fireEvent.change(input(), { target: { value: 'REL' } });

    expect(visibleOptions()).toEqual(['release/1.0']);
  });

  it('selects a branch by click', () => {
    const onChange = jest.fn();
    render(<Harness initial="main" onChange={onChange} />);

    fireEvent.change(input(), { target: { value: 'log' } });
    fireEvent.click(screen.getByRole('option', { name: 'feature/login' }));

    expect(onChange).toHaveBeenLastCalledWith('feature/login');
    expect(input()).toHaveValue('feature/login');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('selects a branch with the arrow keys and Enter, without submitting the surrounding form', () => {
    const onSubmit = jest.fn((event: React.SyntheticEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Harness initial="main" />
      </form>,
    );

    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    expect(input()).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: 'feature/login' }).id);
    fireEvent.keyDown(input(), { key: 'Enter' });

    expect(screen.getByTestId('value')).toHaveTextContent('feature/login');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('wraps upward from the first branch with ArrowUp', () => {
    render(<Harness initial="main" />);

    fireEvent.keyDown(input(), { key: 'ArrowUp' });

    expect(input()).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: 'release/1.0' }).id);
  });

  it('closes on Escape and restores the selected branch', () => {
    render(<Harness initial="main" />);

    fireEvent.change(input(), { target: { value: 'dev' } });
    fireEvent.keyDown(input(), { key: 'Escape' });

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input()).toHaveValue('main');
  });

  it('never keeps a branch that does not exist: leaving the field restores the selection', () => {
    render(<Harness initial="main" />);

    fireEvent.change(input(), { target: { value: 'no-such-branch' } });
    expect(screen.getByText('No branch matches')).toBeInTheDocument();
    fireEvent.blur(input());

    expect(input()).toHaveValue('main');
    expect(screen.getByTestId('value')).toHaveTextContent('main');
  });
});

describe('BranchCombobox as free text with suggestions', () => {
  it('takes whatever is typed as the value', () => {
    const onChange = jest.fn();
    render(<Harness allowCustom onChange={onChange} />);

    fireEvent.change(input(), { target: { value: 'brand-new' } });
    fireEvent.blur(input());

    expect(onChange).toHaveBeenLastCalledWith('brand-new');
    expect(input()).toHaveValue('brand-new');
  });

  it('suggests matching existing branches, and accepts one', () => {
    render(<Harness allowCustom />);

    fireEvent.change(input(), { target: { value: 'ma' } });
    expect(visibleOptions()).toEqual(['main']);
    fireEvent.click(screen.getByRole('option', { name: /main/ }));

    expect(input()).toHaveValue('main');
  });

  it('lets Enter submit the surrounding form when no suggestion is highlighted', () => {
    const onSubmit = jest.fn((event: React.SyntheticEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Harness allowCustom />
        <button type="submit">Go</button>
      </form>,
    );

    fireEvent.change(input(), { target: { value: 'zzz' } });
    expect(screen.queryByText('No branch matches')).not.toBeInTheDocument();
    fireEvent.keyDown(input(), { key: 'Enter' });

    expect(screen.getByTestId('value')).toHaveTextContent('zzz');
  });
});

describe('BranchCombobox when disabled', () => {
  it('does not open', () => {
    render(
      <BranchCombobox id="b" value="main" onChange={jest.fn()} options={BRANCHES} allowCustom={false} disabled />,
    );

    fireEvent.focus(screen.getByRole('combobox'));
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});
