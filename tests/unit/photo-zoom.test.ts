import { describe, expect, it } from 'vitest';
import {
  photoZoomAnchoredOffset,
  photoZoomLevelAfterWheel,
} from '../../apps/web/target-ui/photo-zoom';

describe('photo zoom wheel levels', () => {
  it('steps in 50% increments between 50% and 500%', () => {
    expect(photoZoomLevelAfterWheel(100, -1)).toBe(150);
    expect(photoZoomLevelAfterWheel(300, -1)).toBe(350);
    expect(photoZoomLevelAfterWheel(450, -1)).toBe(500);
    expect(photoZoomLevelAfterWheel(500, -1)).toBe(500);
    expect(photoZoomLevelAfterWheel(100, 1)).toBe(50);
    expect(photoZoomLevelAfterWheel(50, 1)).toBe(50);
    expect(photoZoomLevelAfterWheel(200, 0)).toBe(200);
  });

  it('keeps the cursor point fixed when zooming and after panning', () => {
    expect(photoZoomAnchoredOffset(0, 240, 800, 1200)).toBe(120);
    const enlarged = photoZoomAnchoredOffset(180, 340, 1200, 1600);
    expect((enlarged + 340) / 1600).toBeCloseTo((180 + 340) / 1200);
    expect(photoZoomAnchoredOffset(enlarged, 340, 1600, 1200)).toBeCloseTo(180);
    expect(photoZoomAnchoredOffset(0, 200, 1200, 800)).toBe(0);
    expect(photoZoomAnchoredOffset(0, 200, 0, 800)).toBe(0);
    // 50% is centered; magnifying from below the fitted size uses its centered origin.
    expect(photoZoomAnchoredOffset(0, 600, 600, 1800, 1200)).toBe(300);
    expect(photoZoomAnchoredOffset(300, 600, 1800, 600, 1200)).toBe(0);
  });
});
