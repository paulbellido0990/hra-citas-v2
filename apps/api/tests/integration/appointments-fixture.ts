import { createSchedulingTestDatabase } from './scheduling-fixture.js';

export {
  queryOne,
  schedulingClock,
  waitForBlock,
  waitForBlockedTransactions,
} from './scheduling-fixture.js';

export function createAppointmentsTestDatabase() {
  return createSchedulingTestDatabase({ prefix: 'hra_test_appointments_', requiredPort: '5433' });
}
