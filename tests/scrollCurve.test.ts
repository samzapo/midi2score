import { describe, expect, it } from 'vitest';
import { computeContinuousScrollCenterY } from '../src/render/highlightEngine';

describe('computeContinuousScrollCenterY', () => {
  const systems = [
    { startSec: 0, endSec: 10, centerY: 100 },
    { startSec: 10, endSec: 20, centerY: 360 },
    { startSec: 20, endSec: 30, centerY: 620 },
  ];

  it('holds the current line close to center through the bulk of the line', () => {
    expect(computeContinuousScrollCenterY(systems, 0)).toBeCloseTo(100, 3);
    // Halfway through line 0: shifted less than 5% toward line 1 (13px of 260px)
    const mid = computeContinuousScrollCenterY(systems, 5);
    expect(mid - 100).toBeLessThan(15);
    // Entering final measure (~8.5s of a 10s line): still well within 15% of line 0 center!
    const lateBar = computeContinuousScrollCenterY(systems, 8.5);
    expect(lateBar - 100).toBeLessThan(25);
    // Half a second before the break (final beat): still < 30% away from center (not leaving view!)
    const finalBeat = computeContinuousScrollCenterY(systems, 9.5);
    expect(finalBeat - 100).toBeLessThan(95);
  });

  it('smoothly accelerates across the line break and settles onto the next line with no jumps', () => {
    // Check monotonic non-decreasing and bounded per-10ms step (continuous, zero discontinuities)
    let prev = computeContinuousScrollCenterY(systems, 0);
    let maxStep = 0;
    for (let ms = 10; ms <= 30000; ms += 10) {
      const cur = computeContinuousScrollCenterY(systems, ms / 1000);
      expect(cur).toBeGreaterThanOrEqual(prev - 1e-6);
      maxStep = Math.max(maxStep, cur - prev);
      prev = cur;
    }
    expect(maxStep).toBeLessThan(3.0);
    // Settled cleanly on line 1 shortly after the break
    expect(computeContinuousScrollCenterY(systems, 11.2)).toBeGreaterThan(358);
    expect(computeContinuousScrollCenterY(systems, 11.2)).toBeLessThan(370);
    expect(computeContinuousScrollCenterY(systems, 30)).toBeCloseTo(620, 3);
  });

  it('moves faster near the line break than during the middle hold', () => {
    const holdSpeed =
      computeContinuousScrollCenterY(systems, 5.1) - computeContinuousScrollCenterY(systems, 5.0);
    const breakSpeed =
      computeContinuousScrollCenterY(systems, 9.85) - computeContinuousScrollCenterY(systems, 9.75);
    expect(breakSpeed).toBeGreaterThan(holdSpeed * 5);
  });
});
