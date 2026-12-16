/* @jest-environment jsdom */
import { startVisibleInterval } from '@/lib/visible-interval';

let visibility: DocumentVisibilityState = 'visible';

function setVisibility(next: DocumentVisibilityState): void {
  visibility = next;
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  jest.useFakeTimers();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('startVisibleInterval', () => {
  it('ticks on the interval while the page is visible, but not on start', () => {
    const tick = jest.fn();
    const stop = startVisibleInterval(tick, 1000);

    expect(tick).not.toHaveBeenCalled();
    jest.advanceTimersByTime(3000);
    expect(tick).toHaveBeenCalledTimes(3);
    stop();
  });

  it('stops ticking while hidden and ticks at once on return', () => {
    const tick = jest.fn();
    const stop = startVisibleInterval(tick, 1000);

    setVisibility('hidden');
    jest.advanceTimersByTime(10_000);
    expect(tick).not.toHaveBeenCalled();

    setVisibility('visible');
    expect(tick).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1000);
    expect(tick).toHaveBeenCalledTimes(2);
    stop();
  });

  it('does not double the interval when the page reports visible twice', () => {
    const tick = jest.fn();
    const stop = startVisibleInterval(tick, 1000);

    setVisibility('visible');
    jest.advanceTimersByTime(1000);

    expect(tick).toHaveBeenCalledTimes(1);
    stop();
  });

  it('waits for the page to become visible when started in a hidden tab', () => {
    visibility = 'hidden';
    const tick = jest.fn();
    const stop = startVisibleInterval(tick, 1000);

    jest.advanceTimersByTime(5000);
    expect(tick).not.toHaveBeenCalled();

    setVisibility('visible');
    expect(tick).toHaveBeenCalledTimes(1);
    stop();
  });

  it('stops everything, including the visibility listener, when stopped', () => {
    const tick = jest.fn();
    const stop = startVisibleInterval(tick, 1000);
    stop();

    jest.advanceTimersByTime(5000);
    setVisibility('hidden');
    setVisibility('visible');

    expect(tick).not.toHaveBeenCalled();
  });
});
