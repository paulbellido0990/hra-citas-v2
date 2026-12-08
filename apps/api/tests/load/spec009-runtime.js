/* global __ENV, open, console */

// Shared by bounded checks and campaigns. No alternative HTTP implementation.
const input =
  typeof __ENV !== 'undefined' && __ENV.SPEC009_RUN_DATA
    ? JSON.parse(open(__ENV.SPEC009_RUN_DATA))
    : null;

if (input) {
  globalThis.spec009LedgerSink = (event) => {
    const copy = JSON.parse(JSON.stringify(event));
    console.log(JSON.stringify(copy));
  };
}

export function setup() {
  if (!input) throw new Error('SPEC009_RUN_DATA_REQUIRED');
  return input;
}

export function runtimeOptions(defaults) {
  if (!input?.boundedOptions) return defaults;
  // Stress/Demand import C's business function. C's exported options are unused
  // in those entrypoints; only the entrypoint's own scenarios are scaled.
  if (
    defaults.scenarios.capacity_c &&
    (input.boundedOptions.stress_3000 || input.boundedOptions.demand_800_rps)
  )
    return defaults;
  const allowed = new Set([
    'vus',
    'duration',
    'startTime',
    'maxDuration',
    'iterations',
    'startVUs',
    'stages',
    'rate',
    'timeUnit',
    'preAllocatedVUs',
    'maxVUs',
  ]);
  const scenarios = {};
  for (const [name, original] of Object.entries(defaults.scenarios)) {
    const scale = input.boundedOptions[name];
    if (!scale) throw new Error(`SPEC009_BOUNDED_SCENARIO_MISSING:${name}`);
    for (const key of Object.keys(scale)) {
      if (!allowed.has(key)) throw new Error(`SPEC009_SCALE_ONLY:${key}`);
    }
    scenarios[name] = { ...original, ...scale };
  }
  return { ...defaults, scenarios };
}
