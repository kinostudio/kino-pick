import { describe, expect, it } from 'vitest';
import { formatShutterSpeed } from '../../apps/web/target-ui/capture-metadata';

describe('lightbox shutter speed display', () => {
  it.each([
    [0.00625, '1/160 秒'],
    [1 / 125, '1/125 秒'],
    [1 / 8000, '1/8000 秒'],
    [1 / 3, '1/3 秒'],
    [0.4, '1/2.5 秒'],
    [0.8, '1/1.25 秒'],
    [1, '1 秒'],
    [2.5, '2.5 秒'],
    [30, '30 秒'],
    [null, '—'],
    [undefined, '—'],
  ])('formats exposure seconds %s as %s', (seconds, expected) => {
    expect(formatShutterSpeed(seconds)).toBe(expected);
  });
});
