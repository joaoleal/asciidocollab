import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Pressable } from '@/components/ui/pressable';
import { ScrollArea } from '@/components/ui/scroll-area';
import { PRESSED_INDICATOR } from '@/components/ui/pressed-indicator';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';
import { chosenOption, openOptions, optionNames, pickOption } from '../../helpers/select';
import { tooltipOf } from '../../helpers/tooltip';

const VIEWS = [
  { value: 'list', label: 'Flat list', icon: <svg />, iconOnly: true },
  { value: 'tree', label: 'Folder tree', tooltip: 'Show files under their folders' },
] as const;

const OPTION_ROLE = { toggle: 'button', tabs: 'tab', radio: 'radio' } as const;

/** Presses keys one after another and returns what is chosen after each. */
function press(...keys: string[]) {
  const box = screen.getByRole('combobox', { name: 'City' });
  return keys.map((key) => {
    fireEvent.keyDown(box, { key });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    return chosenOption(box);
  });
}

describe('SegmentedControl', () => {
  test.each([
    ['toggle', 'group', 'button', 'aria-pressed'],
    ['tabs', 'tablist', 'tab', 'aria-selected'],
    ['radio', 'radiogroup', 'radio', 'aria-checked'],
  ] as const)('as %s it is a %s of %s elements carrying %s', (kind, group, option, state) => {
    const onChange = jest.fn();
    render(<SegmentedControl label="Show files as" kind={kind} options={VIEWS} value="list" onChange={onChange} />);

    expect(screen.getByRole(group, { name: 'Show files as' })).toBeInTheDocument();
    expect(screen.getByRole(option, { name: 'Flat list' })).toHaveAttribute(state, 'true');
    expect(screen.getByRole(option, { name: 'Folder tree' })).toHaveAttribute(state, 'false');

    fireEvent.click(screen.getByRole(option, { name: 'Folder tree' }));
    expect(onChange).toHaveBeenCalledWith('tree');
  });

  test('gives every option a tooltip, its name unless there is more to say', () => {
    render(<SegmentedControl label="Show files as" options={VIEWS} value="list" onChange={jest.fn()} />);
    expect(tooltipOf(screen.getByRole('button', { name: 'Flat list' }))).toBe('Flat list');
    expect(tooltipOf(screen.getByRole('button', { name: 'Folder tree' }))).toBe('Show files under their folders');
  });

  test.each(['toggle', 'tabs', 'radio'] as const)(
    'as %s it underlines the chosen option as well as filling it',
    (kind) => {
      render(<SegmentedControl label="Show files as" kind={kind} options={VIEWS} value="tree" onChange={jest.fn()} />);
      const [list, tree] = screen.getAllByRole(OPTION_ROLE[kind]);
      expect(tree).toHaveClass('bg-accent', PRESSED_INDICATOR);
      expect(list).not.toHaveClass(PRESSED_INDICATOR);
    },
  );

  test('links tabs to their panel only when the caller names the panels', () => {
    const { rerender } = render(
      <SegmentedControl label="View" kind="tabs" options={VIEWS} value="list" onChange={jest.fn()} />,
    );
    for (const tab of screen.getAllByRole('tab')) {
      expect(tab).not.toHaveAttribute('id');
      expect(tab).not.toHaveAttribute('aria-controls');
    }

    const linked = VIEWS.map((option) => ({ ...option, id: `tab-${option.value}`, controls: 'view-panel' }));
    rerender(<SegmentedControl label="View" kind="tabs" options={linked} value="list" onChange={jest.fn()} />);
    expect(screen.getByRole('tab', { name: 'Flat list' })).toHaveAttribute('id', 'tab-list');
    expect(screen.getByRole('tab', { name: 'Folder tree' })).toHaveAttribute('aria-controls', 'view-panel');
  });

  test.each([
    ['form', 'h-9'],
    ['toolbar', 'h-8'],
    ['compact', 'h-6'],
  ] as const)('is as tall as a %s button', (size, height) => {
    render(<SegmentedControl label="Show files as" options={VIEWS} value="list" onChange={jest.fn()} size={size} />);
    expect(screen.getByRole('group')).toHaveClass(height);
  });
});

describe('a full-width SegmentedControl', () => {
  test('moves options to a second line when they do not fit, rather than drawing them over each other', () => {
    render(<SegmentedControl label="Show files as" options={VIEWS} value="list" onChange={jest.fn()} layout="fill" />);
    expect(screen.getByRole('group')).toHaveClass('flex-wrap', 'h-auto');
    expect(screen.getByRole('group')).not.toHaveClass('h-6');
    for (const option of screen.getAllByRole('button')) {
      expect(option).toHaveClass('whitespace-nowrap', 'grow');
      expect(option).not.toHaveClass('min-w-0');
    }
  });
});

describe('Pressable', () => {
  test('is a button around its content that never submits a form by accident', () => {
    const onSubmit = jest.fn((event: React.SyntheticEvent) => event.preventDefault());
    const onClick = jest.fn();
    render(
      <form onSubmit={onSubmit}>
        <Pressable onClick={onClick} tooltip="Opens the thread">
          A whole row
        </Pressable>
      </form>,
    );
    const row = screen.getByRole('button', { name: 'A whole row' });
    fireEvent.click(row);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(tooltipOf(row)).toBe('Opens the thread');
  });
});

describe('Select', () => {
  const FRUITS = [
    { value: 'apple', label: 'Apple', icon: <svg data-testid="apple-icon" /> },
    { value: 'pear', label: 'Pear' },
    { value: 'plum', label: 'Plum', unavailable: 'out of season' },
  ] as const;

  test('shows its placeholder, muted, while the value matches no option, and the option once one is picked', () => {
    const { rerender } = render(
      <Select aria-label="Fruit" value="" placeholder="Choose a fruit" options={FRUITS} onChange={jest.fn()} />,
    );
    expect(screen.getByRole('combobox', { name: 'Fruit' })).toHaveTextContent(/^Choose a fruit$/);

    rerender(<Select aria-label="Fruit" value="apple" placeholder="Choose a fruit" options={FRUITS} onChange={jest.fn()} />);
    expect(screen.getByRole('combobox', { name: 'Fruit' })).not.toHaveTextContent(/Choose a fruit/);
  });

  test('shows the chosen option with its icon inside the box', () => {
    render(<Select aria-label="Fruit" value="apple" options={FRUITS} onChange={jest.fn()} />);
    const box = screen.getByRole('combobox', { name: 'Fruit' });
    expect(box).toHaveTextContent(/^Apple$/);
    expect(box).toContainElement(screen.getByTestId('apple-icon'));
  });

  test('lists an unavailable option, disabled, with the reason', () => {
    const onChange = jest.fn();
    render(<Select aria-label="Fruit" value="apple" options={FRUITS} onChange={onChange} />);
    const box = screen.getByRole('combobox', { name: 'Fruit' });
    expect(openOptions(box).map((option) => option.textContent)).toEqual(['Apple', 'Pear', 'Plum (out of season)']);
    expect(screen.getByRole('option', { name: 'Plum (out of season)' })).toBeDisabled();
  });

  test('reports what is picked with the keyboard', () => {
    const onChange = jest.fn();
    render(<Select aria-label="Fruit" value="apple" options={FRUITS} onChange={onChange} />);
    pickOption(screen.getByRole('combobox', { name: 'Fruit' }), 'Pear');
    expect(onChange).toHaveBeenCalledWith('pear');
  });

  test.each([
    ['form', 'h-9'],
    ['toolbar', 'h-8'],
    ['compact', 'h-6'],
  ] as const)('is as tall as a %s button', (size, height) => {
    render(<Select aria-label="Fruit" value="apple" options={FRUITS} onChange={jest.fn()} size={size} />);
    expect(screen.getByRole('combobox')).toHaveClass(height);
  });

  test('can offer an unset choice with an empty value', () => {
    const onChange = jest.fn();
    const options = [{ value: '', label: 'Not set' }, { value: 'apple', label: 'Apple' }];
    const { rerender } = render(<Select aria-label="Fruit" value="" options={options} onChange={onChange} />);
    const box = screen.getByRole('combobox', { name: 'Fruit' });
    expect(chosenOption(box)).toBe('Not set');
    expect(optionNames(box)).toEqual(['Not set', 'Apple']);

    rerender(<Select aria-label="Fruit" value="apple" options={options} onChange={onChange} />);
    pickOption(box, 'Not set');
    expect(onChange.mock.calls).toEqual([['']]);
  });

  test('its text is only the chosen label, also when it is as wide as the longest one', () => {
    render(<Select aria-label="Fruit" value="pear" options={FRUITS} onChange={jest.fn()} layout="hug" />);
    expect(chosenOption(screen.getByRole('combobox'))).toBe('Pear');
  });

  describe('while closed, as a native select', () => {
    const CITIES = [
      { value: 'bern', label: 'Bern' },
      { value: 'lima', label: 'Lima' },
      { value: 'lille', label: 'Lille', unavailable: 'full' },
      { value: 'lisbon', label: 'Lisbon' },
      { value: 'new-delhi', label: 'New Delhi' },
      { value: 'new-york', label: 'New York' },
    ];

    function Cities({ start, onChange = jest.fn() }: { start: string; onChange?: (value: string) => void }) {
      const [value, setValue] = React.useState(start);
      const change = (next: string) => {
        onChange(next);
        setValue(next);
      };
      return <Select aria-label="City" value={value} options={CITIES} onChange={change} />;
    }

    test('arrows, Home and End change the value in place and skip what is unavailable', () => {
      render(<Cities start="bern" />);
      expect(press('ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'End', 'Home')).toEqual([
        'Lima', 'Lisbon', 'Lima', 'Lisbon', 'Lima', 'New York', 'Bern',
      ]);
    });

    test('inside a toolbar, only up and down change the value; left, right, Home and End are the toolbar\'s', () => {
      const onChange = jest.fn();
      render(<div role="toolbar" aria-label="Settings tools"><Cities start="lima" onChange={onChange} /></div>);
      expect(press('ArrowRight', 'ArrowLeft', 'End', 'Home')).toEqual(['Lima', 'Lima', 'Lima', 'Lima']);
      expect(onChange).not.toHaveBeenCalled();
      expect(press('ArrowDown')).toEqual(['Lisbon']);
    });

    test('a step past either end changes nothing', () => {
      const onChange = jest.fn();
      render(<Cities start="bern" onChange={onChange} />);
      press('ArrowUp', 'Home');
      expect(onChange).not.toHaveBeenCalled();
    });

    test('typing finds an option, a space included', () => {
      render(<Cities start="bern" />);
      expect(press('n', 'e', 'w', ' ', 'y')).toEqual(['New Delhi', 'New Delhi', 'New Delhi', 'New Delhi', 'New York']);
    });

    test('the same letter again goes round the options it starts', () => {
      render(<Cities start="bern" />);
      expect(press('l', 'l', 'l')).toEqual(['Lima', 'Lisbon', 'Lima']);
    });

    test.each([['Enter', {}], [' ', {}], ['ArrowDown', { altKey: true }]])('%j opens the list %o', (key, modifiers) => {
      const onChange = jest.fn();
      render(<Cities start="bern" onChange={onChange} />);
      fireEvent.keyDown(screen.getByRole('combobox'), { key, ...modifiers });
      expect(screen.getByRole('listbox')).toBeInTheDocument();
      expect(onChange).not.toHaveBeenCalled();
    });
  });

  test('a reason it cannot be changed keeps it focusable, says why, and blocks every way in', () => {
    const onChange = jest.fn();
    render(<Select aria-label="Fruit" value="apple" options={FRUITS} onChange={onChange} disabledReason="The last owner" />);
    const box = screen.getByRole('combobox', { name: 'Fruit' });
    expect(box).toHaveAttribute('aria-disabled', 'true');
    expect(box).not.toHaveAttribute('disabled');
    expect(tooltipOf(box)).toBe('The last owner');
    for (const key of ['Enter', ' ', 'ArrowDown', 'End', 'p']) fireEvent.keyDown(box, { key });
    fireEvent.pointerDown(box, { button: 0, pointerType: 'mouse' });
    fireEvent.click(box);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  test('draws nothing React complains about', () => {
    const complaints = jest.spyOn(console, 'error').mockImplementation(() => {});
    render(<Select aria-label="Fruit" value="apple" options={FRUITS} onChange={jest.fn()} />);
    openOptions(screen.getByRole('combobox', { name: 'Fruit' }));
    expect(complaints).not.toHaveBeenCalled();
    complaints.mockRestore();
  });

  test('in a form, the hidden native select stays inside its own box, so it cannot lengthen the page', () => {
    const { container } = render(
      <form>
        <Select aria-label="Fruit" value="apple" options={FRUITS} onChange={jest.fn()} />
      </form>,
    );
    const box = container.querySelector('form > .relative');
    expect(box).toContainElement(container.querySelector('select'));
    expect(box).toContainElement(screen.getByRole('combobox', { name: 'Fruit' }));
  });

  test('a disabled fieldset around it keeps the list shut', () => {
    const fruit = <Select aria-label="Fruit" value="apple" options={FRUITS} onChange={jest.fn()} />;
    const { rerender } = render(<fieldset disabled>{fruit}</fieldset>);
    const box = screen.getByRole('combobox', { name: 'Fruit' });
    // jsdom has no pointer events, so the one Radix reads is spelled out.
    const pressBox = () => {
      const press = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
      Object.defineProperty(press, 'pointerType', { value: 'mouse' });
      fireEvent(box, press);
    };
    pressBox();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    rerender(<fieldset>{fruit}</fieldset>);
    pressBox();
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });
});

describe('DropdownMenuItem', () => {
  test('marks an entry that opens a dialog, without changing its name', () => {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>Open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem opens="dialog">Rename</DropdownMenuItem>
          <DropdownMenuItem>Collapse all</DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href="/settings">Settings</a>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const rename = screen.getByRole('menuitem', { name: 'Rename' });
    expect(rename.querySelector('[data-opens-dialog]')).not.toBeNull();
    expect(rename).toHaveAttribute('aria-haspopup', 'dialog');
    expect(screen.getByRole('menuitem', { name: 'Collapse all' })).toHaveTextContent(/^Collapse all$/);
    expect(screen.getByRole('menuitem', { name: 'Settings' })).toHaveAttribute('href', '/settings');
  });
});

describe('checkable DropdownMenu entries', () => {
  test('mark the chosen entry of a single-choice list and show the markup beside each entry as text', () => {
    const onValueChange = jest.fn();
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>Heading</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuRadioGroup value="2" onValueChange={onValueChange}>
            <DropdownMenuRadioItem value="1" hint="== ">Heading 1</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="2" hint="<b>=== </b>">Heading 2</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    expect(screen.getByRole('menuitemradio', { name: /Heading 2/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('menuitemradio', { name: /Heading 1/ })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('menuitemradio', { name: /Heading 2/ })).toHaveTextContent('<b>=== </b>');
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Heading 1/ }));
    expect(onValueChange).toHaveBeenCalledWith('1');
  });

  test('mark an on/off entry as checked and report the change', () => {
    const onCheckedChange = jest.fn();
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>More tools</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuCheckboxItem checked onCheckedChange={onCheckedChange}>
            Soft Wrap
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const entry = screen.getByRole('menuitemcheckbox', { name: 'Soft Wrap' });
    expect(entry).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(entry);
    expect(onCheckedChange).toHaveBeenCalledWith(false);
  });

  test('show an entry\'s hint beside it without changing its name', () => {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>More tools</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem hint="footnote:[]">Footnote</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const entry = screen.getByRole('menuitem', { name: /^Footnote/ });
    expect(entry).toHaveTextContent('Footnotefootnote:[]');
  });
});

describe('ScrollArea', () => {
  test('scrolls natively with the always-visible scrollbar style', () => {
    render(<ScrollArea data-testid="area">Text</ScrollArea>);
    expect(screen.getByTestId('area')).toHaveClass('scroll-area');
  });
});
