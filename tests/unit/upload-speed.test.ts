import { expect, it } from 'vitest';
import { uploadSpeed } from '../../apps/web/target-ui/upload-speed';

it('averages the whole run and only the last ten seconds', () => {
  const transfers = [
    { at: 2_000, bytes: 30_000_000 },
    { at: 15_000, bytes: 10_000_000 },
  ];
  expect(uploadSpeed(transfers, 0, 20_000)).toEqual({
    average: 2_000_000,
    recent: 1_000_000,
  });
  // Nothing landed lately: unknown, not zero.
  expect(uploadSpeed(transfers, 0, 40_000).recent).toBeNull();
  // A run shorter than ten seconds is not diluted to ten.
  expect(uploadSpeed([{ at: 2_000, bytes: 4_000 }], 0, 2_000).recent).toBe(
    2_000,
  );
  expect(uploadSpeed([], 0, 5_000)).toEqual({ average: null, recent: null });
});
