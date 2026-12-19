import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useWidthOf } from '@/hooks/use-element-width';

/** A box that exists only while shown, reporting the width the hook reads for it. */
function Probe() {
  const [shown, setShown] = useState(false);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const width = useWidthOf(element);
  return (
    <>
      <output>{width ?? 'none'}</output>
      <input type="checkbox" aria-label="shown" checked={shown} onChange={() => setShown(!shown)} />
      {shown && <div ref={setElement} />}
    </>
  );
}

describe('useWidthOf', () => {
  beforeEach(() => {
    jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(240);
  });

  afterEach(() => jest.restoreAllMocks());

  it('measures an element that appears after the component mounted, and forgets it when it goes', () => {
    render(<Probe />);
    expect(screen.getByRole('status')).toHaveTextContent('none');

    act(() => fireEvent.click(screen.getByRole('checkbox', { name: 'shown' })));
    expect(screen.getByRole('status')).toHaveTextContent('240');

    act(() => fireEvent.click(screen.getByRole('checkbox', { name: 'shown' })));
    expect(screen.getByRole('status')).toHaveTextContent('none');
  });
});
