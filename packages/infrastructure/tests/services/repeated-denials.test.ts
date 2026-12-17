import { RepeatedDenials } from '../../src/services/repeated-denials';

describe('RepeatedDenials', () => {
  let time = 0;
  const create = (capacity?: number) => new RepeatedDenials({ now: () => time, capacity });

  beforeEach(() => {
    time = 0;
  });

  it('tells the first denial from its repeats, per subject', () => {
    const denials = create();
    expect(denials.isRepeat('ada|guide', 'locked')).toBe(false);
    expect(denials.isRepeat('ada|guide', 'locked')).toBe(true);
    expect(denials.isRepeat('ben|guide', 'locked')).toBe(false);
    expect(denials.isRepeat('ada|notes', 'locked')).toBe(false);
  });

  it('counts a denial for another reason as a first one', () => {
    const denials = create();
    denials.isRepeat('ada|guide', 'locked');
    expect(denials.isRepeat('ada|guide', 'not_a_member')).toBe(false);
  });

  it('starts over once access was granted', () => {
    const denials = create();
    denials.isRepeat('ada|guide', 'locked');
    denials.granted('ada|guide');
    expect(denials.isRepeat('ada|guide', 'locked')).toBe(false);
  });

  it('starts over after ten quiet minutes, but not while the repeats go on', () => {
    const denials = create();
    denials.isRepeat('ada|guide', 'locked');
    for (let repeat = 0; repeat < 5; repeat += 1) {
      time += 9 * 60_000;
      expect(denials.isRepeat('ada|guide', 'locked')).toBe(true);
    }
    time += 10 * 60_000;
    expect(denials.isRepeat('ada|guide', 'locked')).toBe(false);
  });

  it('remembers a bounded number of subjects, dropping the one denied longest ago', () => {
    const denials = create(2);
    denials.isRepeat('a', 'locked');
    denials.isRepeat('b', 'locked');
    denials.isRepeat('a', 'locked');
    denials.isRepeat('c', 'locked');
    expect(denials.isRepeat('a', 'locked')).toBe(true);
    expect(denials.isRepeat('b', 'locked')).toBe(false);
  });
});
