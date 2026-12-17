import { useRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { AnchoredPopup } from '@/components/ui/anchored-popup';

function Field({ box }: { box: DOMRect }) {
  const anchor = useRef<HTMLDivElement>(null);
  return (
    <>
      <div
        ref={(element) => {
          anchor.current = element;
          if (element !== null) element.getBoundingClientRect = () => box;
        }}
      />
      <AnchoredPopup anchor={anchor} role="listbox" aria-label="Matches">
        <li role="option" aria-selected={false}>main</li>
      </AnchoredPopup>
    </>
  );
}

/** Makes every element report `height` as the height of its content, which jsdom never measures. */
function contentHeightIs(height: number): void {
  jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(height);
}

describe('AnchoredPopup', () => {
  afterEach(() => jest.restoreAllMocks());

  it('is drawn in the top layer, where no dialog around the field can cut it off', () => {
    const showPopover = jest.fn();
    Object.defineProperty(HTMLElement.prototype, 'showPopover', { configurable: true, value: showPopover });
    try {
      render(<Field box={new DOMRect(20, 100, 300, 36)} />);
      expect(screen.getByRole('listbox')).toHaveAttribute('popover', 'manual');
      expect(showPopover).toHaveBeenCalledTimes(1);
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
    }
  });

  it('hangs under its field, as wide as the field', () => {
    contentHeightIs(120);
    render(<Field box={new DOMRect(20, 100, 300, 36)} />);
    expect(screen.getByRole('listbox')).toHaveStyle({ left: '20px', width: '300px', top: '140px' });
  });

  it('goes above the field when there is no room below it', () => {
    contentHeightIs(200);
    render(<Field box={new DOMRect(20, window.innerHeight - 60, 300, 36)} />);
    const { style } = screen.getByRole('listbox');
    expect(style.bottom).toBe('64px');
    expect(style.top).toBe('auto');
  });

  it('follows the field when something around it scrolls, but not when its own items scroll', () => {
    contentHeightIs(120);
    const box = new DOMRect(20, 100, 300, 36);
    render(<Field box={box} />);
    box.y = 50;
    fireEvent.scroll(screen.getByRole('listbox'));
    expect(screen.getByRole('listbox')).toHaveStyle({ top: '140px' });
    fireEvent.scroll(document);
    expect(screen.getByRole('listbox')).toHaveStyle({ top: '90px' });
  });
});
