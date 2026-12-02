import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import {
  MAX_OPERATIONS,
  type Operation,
  type createOperationRegistry,
} from './operation-registry.js';

const windowMs = 5 * 60_000;
const overflow = 60_000;
const maxUint32 = 0xffff_ffff;

interface Counters {
  bins?: Uint32Array;
  completed: number;
  success: number;
  expected: number;
  technicalFailures: number;
  saturated: boolean;
}

function empty(): Counters {
  return { completed: 0, success: 0, expected: 0, technicalFailures: 0, saturated: false };
}

function percentile(bins: Uint32Array, count: number, rank: number) {
  let remaining = Math.ceil(rank * count);
  for (let index = 0; index < overflow; index++) {
    remaining -= bins[index]!;
    if (remaining <= 0) return index;
  }
  return null;
}

export function createMetrics(
  registry: ReturnType<typeof createOperationRegistry>,
  { clock = Date.now, counterMax = maxUint32 } = {},
) {
  const instance = randomUUID();
  const startedAt = clock();
  let start = Math.floor(startedAt / windowMs) * windowMs;
  const series = new Map(registry.operations.map((operation) => [operation, empty()]));
  let bufferBytes = 0;
  // Each series owns one lazy buffer. Reserve 4 KiB per series for descriptors, map entries and summaries.
  const budgetBytes = MAX_OPERATIONS * ((overflow + 1) * Uint32Array.BYTES_PER_ELEMENT + 4_096);
  function rotate(at: number) {
    const next = Math.floor(at / windowMs) * windowMs;
    if (next === start) return;
    start = next;
    for (const counters of series.values()) {
      counters.bins?.fill(0);
      Object.assign(counters, empty());
    }
  }
  function record(key: Operation, status: number, duration: number) {
    const counters = series.get(key);
    if (!counters) throw new Error('Unregistered metric operation.');
    rotate(clock());
    if (counters.completed === counterMax) {
      counters.saturated = true;
      return;
    }
    if (!counters.bins) {
      counters.bins = new Uint32Array(overflow + 1);
      bufferBytes += counters.bins.byteLength;
    }
    const bin = Math.min(overflow, Math.max(0, Math.floor(duration)));
    counters.bins[bin] = counters.bins[bin]! + 1;
    counters.completed++;
    if (status >= 500) counters.technicalFailures++;
    else if (status >= 400) counters.expected++;
    else counters.success++;
  }
  const middleware: RequestHandler = (req, res, next) => {
    const entered = performance.now();
    function complete() {
      res.removeListener('close', cancel);
      record(registry.resolve(req, res), res.statusCode, performance.now() - entered);
    }
    function cancel() {
      res.removeListener('finish', complete);
    }
    res.once('finish', complete);
    res.once('close', cancel);
    next();
  };
  return {
    middleware,
    record,
    budgetBytes,
    get bufferBytes() {
      return bufferBytes;
    },
    snapshot() {
      const cut = clock();
      rotate(cut);
      return {
        instance,
        startedAt: new Date(startedAt).toISOString(),
        windowStart: new Date(start).toISOString(),
        windowEnd: new Date(start + windowMs).toISOString(),
        cut: new Date(cut).toISOString(),
        series: Array.from(series, ([operation, counters]) => {
          const { bins, completed, success, expected, technicalFailures, saturated } = counters;
          const measured = bins && completed > 0 && !saturated;
          const p50Ms = measured ? percentile(bins, completed, 0.5) : null;
          const p95Ms = measured ? percentile(bins, completed, 0.95) : null;
          return {
            ...operation,
            completed,
            success,
            expected,
            technicalFailures,
            technicalFailureRate:
              completed && !saturated ? (100 * technicalFailures) / completed : null,
            p50Ms,
            p95Ms,
            latencyCensored: Boolean(bins?.[overflow] && (p50Ms === null || p95Ms === null)),
            saturated,
          };
        }),
      };
    },
  };
}
