import { runtimeOptions } from './spec009-runtime.js';
export { setup } from './spec009-runtime.js';
import runCapacityC from './spec009-capacity.k6.js';

export const PROFILE_DEMAND800_CONTRACT = Object.freeze({
  profile: 'Demand800',
  requiresReadyPreflight: true,
  mutualExclusionRequired: true,
  freshFixtureRequired: true,
  executor: 'constant-arrival-rate',
  arrivalRatePerSecond: 800,
  durationSeconds: 300,
  diagnosticOnly: true,
  replacesProfileC: false,
  introducesNewSlo: false,
  reportsDroppedIterationsSeparately: true,
});

export const options = runtimeOptions({
  scenarios: {
    demand_800_rps: {
      executor: 'constant-arrival-rate',
      rate: 800,
      timeUnit: '1s',
      duration: '300s',
      preAllocatedVUs: 800,
      maxVUs: 2400,
    },
  },
});

export default function (data) {
  return runCapacityC(data);
}
