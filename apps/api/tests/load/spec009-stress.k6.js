import { runtimeOptions } from './spec009-runtime.js';
export { setup } from './spec009-runtime.js';
import runCapacityC from './spec009-capacity.k6.js';

export const PROFILE_STRESS3000_CONTRACT = Object.freeze({
  profile: 'Stress3000',
  requiresReadyPreflight: true,
  mutualExclusionRequired: true,
  freshFixtureRequired: true,
  rampUpSeconds: 30,
  peakVus: 3000,
  holdSeconds: 300,
  rampDownSeconds: 60,
  recoverySeconds: 30,
  exploratoryOnly: true,
  claimsCapacity3000: false,
  appliesProfileCLatencyThresholds: false,
});

export const options = runtimeOptions({
  scenarios: {
    stress_3000: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '30s', target: 3000 },
        { duration: '300s', target: 3000 },
        { duration: '60s', target: 0 },
        { duration: '30s', target: 0 }, // recovery observation
      ],
      gracefulRampDown: '15s',
      gracefulStop: '15s',
    },
  },
});

export default function (data) {
  return runCapacityC(data);
}
