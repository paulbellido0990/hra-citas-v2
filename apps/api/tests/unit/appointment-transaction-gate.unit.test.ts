import { describe, expect, it } from 'vitest';
import {
  MAX_CONCURRENT_HRA_WRITES_PER_INSTANCE,
  withHraWriteGate,
} from '../../src/modules/appointments/appointment-transaction.js';

describe('T049 per-instance HRA write gate (prevents foreground SQL permit starvation)', () => {
  it('caps concurrent writes per Prisma instance to 8 (leaving foreground permits for auth/audit) and releases on error', async () => {
    const instance = {};
    let active = 0;
    let peak = 0;
    const tasks = Array.from({ length: 24 }, (_, idx) =>
      withHraWriteGate(instance, async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        if (idx === 3) throw new Error('CONFLICT_SIMULATED');
        return idx;
      }).catch((err: Error) => err.message),
    );

    const results = await Promise.all(tasks);
    expect(peak).toBe(MAX_CONCURRENT_HRA_WRITES_PER_INSTANCE);
    expect(peak).toBe(8);
    expect(active).toBe(0);
    expect(results[3]).toBe('CONFLICT_SIMULATED');
    expect(results.filter((r) => typeof r === 'number')).toHaveLength(23);
  });
});
