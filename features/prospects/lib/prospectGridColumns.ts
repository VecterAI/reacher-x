/**
 * Columns that fit, as in `repeat(auto-fit, minmax(min(100%, minColumnWidth), 1fr))`.
 * Callers cap it at the item count, since auto-fit collapses empty tracks.
 */
export function getGridColumnCount(
  width: number,
  minColumnWidth: number,
  gap: number
): number {
  return Math.max(1, Math.floor((width + gap) / (minColumnWidth + gap)));
}
