import { Client } from 'pg';

// Receipt of a successful Provision, held outside the measured manifest. Caller
// supplies the independently expected run/owner, not values inferred from a URL.
export interface ExclusiveTestServer {
  runId: string;
  owner: string;
  expectedRunId: string;
  expectedOwner: string;
  incarnation: string;
  host: string;
  port: string;
  systemIdentifier: string;
  databaseOwner: string;
}

export function testMaintenanceUrl(source: string | undefined, requiredPort?: string) {
  const url = new URL(source ?? '');
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    (requiredPort !== undefined &&
      url.port !== requiredPort &&
      !(process.env.CI === 'true' && url.port === '5432' && url.pathname === '/hra_citas_v2_ci')) ||
    [...url.searchParams.keys()].some((key) => key !== 'schema')
  ) {
    throw new Error('Test fixtures require the loopback PostgreSQL service.');
  }
  url.search = '';
  url.pathname = '/postgres';
  return url;
}

// The expected URL must come from the successful CREATE DATABASE in this run.
export async function verifyCreatedTestDatabase(
  expected: URL,
  target: string | undefined,
  exclusive?: ExclusiveTestServer,
) {
  if (
    target !== expected.href ||
    !/^\/hra_test_[a-z0-9_]+_[a-f0-9]{16,32}$/.test(expected.pathname) ||
    expected.search !== ''
  ) {
    throw new Error('Expected the database created by this TEST fixture.');
  }
  testMaintenanceUrl(target);
  if (exclusive || expected.pathname.startsWith('/hra_test_spec009_')) {
    const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
    if (
      !exclusive ||
      process.env.NODE_ENV !== 'test' ||
      !uuid.test(exclusive.runId) ||
      !uuid.test(exclusive.incarnation) ||
      exclusive.runId !== exclusive.expectedRunId ||
      !exclusive.owner ||
      exclusive.owner !== exclusive.expectedOwner ||
      expected.pathname !== `/hra_test_spec009_${exclusive.runId.replaceAll('-', '')}` ||
      expected.hostname !== exclusive.host ||
      expected.port !== exclusive.port ||
      exclusive.host !== '127.0.0.1' ||
      !/^\d+$/.test(exclusive.port) ||
      Number(exclusive.port) < 49152 ||
      Number(exclusive.port) > 65535 ||
      !/^\d+$/.test(exclusive.systemIdentifier) ||
      !exclusive.databaseOwner
    )
      throw new Error('Expected the exclusive server provisioned by this SPEC-009 run.');
  }
  const client = new Client({ connectionString: target, connectionTimeoutMillis: 1_000 });
  try {
    await client.connect();
    if (exclusive) {
      const { rows } = await client.query<{ system_id: string; cluster: string; owner: string }>(
        `SELECT system_identifier::text AS system_id, current_setting('cluster_name') AS cluster,
                current_user AS owner FROM pg_control_system()`,
      );
      if (
        rows[0]?.system_id !== exclusive.systemIdentifier ||
        rows[0]?.cluster !== `spec009-${exclusive.incarnation}` ||
        rows[0]?.owner !== exclusive.databaseOwner
      ) {
        throw new Error('The PostgreSQL server incarnation or owner does not match Provision.');
      }
    }
    const { rows } = await client.query<{ name: string; owns: boolean }>(
      `SELECT current_database() AS name, current_user = pg_get_userbyid(datdba) AS owns
       FROM pg_database WHERE datname = current_database()`,
    );
    if (rows[0]?.name !== expected.pathname.slice(1) || !rows[0].owns)
      throw new Error('The TEST fixture does not own the database.');
    return rows[0].name;
  } finally {
    await client.end();
  }
}
