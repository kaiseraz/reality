import { describe, expect, it } from 'vitest';
import { wallLayout } from './ComputersOverview.tsx';

/** The height a screen of this width takes with its name line (5:4 screen, 38 px foot). */
const tall = (w: number) => (w * 1024) / 1280 + 38;

describe('the wall of computers', () => {
  it('shows every screen at once, as large as fits, never taller than its space', () => {
    for (const [count, width, height] of [
      [6, 1135, 1040],
      [6, 1135, 680],
      [6, 420, 900],
      [2, 1135, 1040],
      [9, 800, 600],
    ] as const) {
      const { cols, tileWidth } = wallLayout(count, width, height);
      const rows = Math.ceil(count / cols);
      expect(tileWidth).toBeGreaterThan(0);
      expect(cols * tileWidth + 12 * (cols - 1)).toBeLessThanOrEqual(width);
      expect(rows * tall(tileWidth) + 12 * (rows - 1)).toBeLessThanOrEqual(height + 1);
    }
  });

  it('picks the columns that give the biggest screens', () => {
    // Tall and narrow: one above the other. Wide and low: side by side.
    expect(wallLayout(2, 500, 1000).cols).toBe(1);
    expect(wallLayout(2, 1200, 450).cols).toBe(2);
    // Six in a wide, low panel: three across, two rows.
    expect(wallLayout(6, 1135, 680).cols).toBe(3);
  });
});
