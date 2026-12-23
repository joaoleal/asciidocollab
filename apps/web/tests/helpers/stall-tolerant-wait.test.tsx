import { useEffect, useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';

/** Blocks the event loop, as a long garbage collection or a starved CI runner does. */
function block(milliseconds: number): void {
  const end = performance.now() + milliseconds;
  while (performance.now() < end);
}

/** Shows its text one resolved promise after mounting, as a component with a mocked read does. */
function Loaded() {
  const [text, setText] = useState('loading');
  useEffect(() => {
    void Promise.resolve('loaded').then(setText);
  }, []);
  return <p>{text}</p>;
}

describe('waiting for a render while the machine stalls', () => {
  it('still sees state that arrives after a stall longer than the whole wait', async () => {
    render(<Loaded />);
    let stalled = false;
    await waitFor(() => {
      if (!stalled) {
        stalled = true;
        block(1200);
      }
      expect(screen.getByText('loaded')).toBeInTheDocument();
    });
  });

  it('fails after one second when nothing stalled and the condition never holds', async () => {
    const startedAt = performance.now();
    await expect(waitFor(() => expect('loading').toBe('loaded'))).rejects.toThrow('Expected: "loaded"');
    expect(performance.now() - startedAt).toBeLessThan(2000);
  });

  it('gives up with the assertion that failed when every attempt stalls', async () => {
    let attempts = 0;
    const wait = waitFor(
      () => {
        attempts += 1;
        block(300);
        expect('loading').toBe('loaded');
      },
      { timeout: 100 },
    );
    await expect(wait).rejects.toThrow('Expected: "loaded"');
    expect(attempts).toBeGreaterThan(1);
  });
});
