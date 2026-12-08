/** The next boundary is computed by the canonical SQL relation, over the full
 * matching set. Unknown or already elapsed boundaries forbid publication. */
export function offerValidUntil(observedAt: Date, nextBoundary: Date | null): Date | null {
  if (
    !Number.isFinite(observedAt.getTime()) ||
    !nextBoundary ||
    !Number.isFinite(nextBoundary.getTime()) ||
    nextBoundary <= observedAt
  )
    return null;
  return new Date(Math.min(observedAt.getTime() + 5000, nextBoundary.getTime()));
}
