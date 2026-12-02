import { Client } from 'pg';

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
export async function verifyCreatedTestDatabase(expected: URL, target: string | undefined) {
  if (
    target !== expected.href ||
    !/^\/hra_test_[a-z0-9_]+_[a-f0-9]{16,32}$/.test(expected.pathname) ||
    expected.search !== ''
  ) {
    throw new Error('Expected the database created by this TEST fixture.');
  }
  testMaintenanceUrl(target);
  const client = new Client({ connectionString: target, connectionTimeoutMillis: 1_000 });
  try {
    await client.connect();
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
