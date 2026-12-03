import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs';
import { createConnection, createServer, type Server } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { generateOpaqueToken } from '../../src/shared/security/tokens.js';
import { hashPassword } from '../../src/shared/security/password.js';
import type { withSpec009GenerationDatabase } from './test-database-target.js';

type Fixture = Parameters<Parameters<typeof withSpec009GenerationDatabase>[0]>[0];
export interface ApiInstance {
  runId: string;
  instanceId: string;
  pid: number;
  host: string;
  port: number;
  url: string;
  origin?: string;
  node: string;
  buildDigest: string;
  configurationProof: string;
  bootstrap: { generations: number; guards: number };
}
const repo = path.resolve(import.meta.dirname, '../../../..');
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const write = (file: string, data: unknown) =>
  writeFileSync(file, JSON.stringify(data), { mode: 0o600 });

/** Uses only the owned, frozen TEST fixture. Actual Node24/dist servers, not two
 * Express objects or a proxy. The caller must close before releasing the DB. */
export async function startSpec009TwoApis(
  f: Fixture,
  options: {
    fault?: 'second-exit' | 'second-port' | 'second-secret';
    cacheMode?: 'off' | 'shared';
    prepare?: () => Promise<void>;
  } = {},
) {
  if (!f.apiTargets || f.apiTargets.length !== 2 || !f.redisUrl)
    throw new Error('Explicit I1 topology required');
  const root = path.dirname(f.manifestPath),
    buildRoot = path.join(repo, 'apps/api/dist');
  const inventory: { path: string; sha256: string }[] = [];
  function visit(directory: string) {
    if (lstatSync(directory).isSymbolicLink()) throw new Error('Build links forbidden');
    for (const name of readdirSync(directory).sort()) {
      const file = path.join(directory, name),
        stat = lstatSync(file);
      if (stat.isSymbolicLink()) throw new Error('Build links forbidden');
      if (stat.isDirectory()) visit(file);
      else if (stat.isFile())
        inventory.push({
          path: path.relative(buildRoot, file).split(path.sep).join('/'),
          sha256: sha(readFileSync(file)),
        });
    }
  }
  visit(buildRoot);
  const inventoryPath = path.join(root, 'build-inventory.json');
  write(inventoryPath, inventory);
  const buildDigest = sha(readFileSync(inventoryPath));
  await f.migrate(false);
  await f.client.query(
    `INSERT INTO hra_establishment(id,institutional_code,name,address,contact_channel,general_hours,updated_at)
    VALUES($1,'HRA-SPEC009','Synthetic HRA','Synthetic address','Synthetic contact','Synthetic hours',clock_timestamp())`,
    [f.hraId],
  );
  await f.bootstrap(f.hraId);
  await options.prepare?.();
  // Migrator provisions once; actual API logins cannot bootstrap or mutate the
  // technical tables. Business writes retain the security-definer triggers.
  const password = randomBytes(32).toString('hex');
  await f.client.query(
    `ALTER ROLE spec009_api LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`,
  );
  await f.client.query(`GRANT USAGE ON SCHEMA public TO spec009_api;
    GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO spec009_api;
    GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO spec009_api;
    REVOKE ALL ON cache_generations,report_admission_guard,"_prisma_migrations" FROM spec009_api;
    GRANT SELECT ON cache_generations,report_admission_guard TO spec009_api;
    GRANT EXECUTE ON FUNCTION spec009_claim_report_guard(uuid,text,uuid,uuid,uuid),spec009_release_report_guard(uuid,smallint,uuid,uuid,uuid) TO spec009_api`);
  const apiConnection = new URL(f.connection);
  apiConnection.username = 'spec009_api';
  apiConnection.password = password;
  const shared = {
    NODE_ENV: 'test',
    DATABASE_URL: apiConnection.href,
    REDIS_URL: f.redisUrl,
    SPEC009_RUN_ID: f.runId,
    CACHE_MODE: options.cacheMode ?? 'off',
    CACHE_NAMESPACE: `hra:spec009:${f.runId}:v1`,
    CSRF_SECRET: randomBytes(32).toString('hex'),
    MFA_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    REPORT_SEAL_KEY: randomBytes(32).toString('hex'),
    COOKIE_SECURE: 'false',
    WEB_BASE_URL: `http://127.0.0.1:${f.apiTargets[0]!.port}`,
    API_HOST: '127.0.0.1',
    TRUST_PROXY: 'false',
  };
  const handshakeKey = randomBytes(32).toString('hex');
  const configurationProof = createHmac('sha256', handshakeKey)
    .update(JSON.stringify(shared))
    .digest('hex');
  const privateFiles: string[] = [];
  const proofDirectory = path.join(root, 'backend-proofs');
  mkdirSync(proofDirectory, { mode: 0o700 });
  const controlDirectory = path.join(root, 'cache-controls');
  mkdirSync(controlDirectory, { mode: 0o700 });
  const instances = f.apiTargets.map((target, index) => {
    const prefix = path.join(root, `api-${index}`);
    const api = {
      host: target.host,
      port: target.port,
      entry: `${prefix}.mjs`,
      ready: `${prefix}.ready.json`,
      registration: `${prefix}.registered`,
      privateConfig: `${prefix}.private.json`,
      stop: `${prefix}.stop`,
      closed: `${prefix}.closed`,
    };
    const childShared = { ...shared };
    if (index === 1 && options.fault === 'second-secret')
      childShared.CSRF_SECRET = randomBytes(32).toString('hex');
    write(api.privateConfig, {
      shared: childShared,
      handshakeKey,
      hraId: f.hraId,
      fault: index === 1 && options.fault === 'second-exit',
      buildDigest,
      proofDirectory,
      control: path.join(controlDirectory, String(index)),
      ...api,
    });
    privateFiles.push(api.privateConfig);
    // Registration is published only after PROCESS_CREATED is durably appended.
    // No .env, TS loader, watcher, npm command, or secret command-line argument.
    writeFileSync(
      api.entry,
      `
      import {readFileSync,writeFileSync,existsSync,renameSync,unlinkSync} from 'node:fs';
      import {createHmac} from 'node:crypto';
      import {setTimeout as delay} from 'node:timers/promises';
      import path from 'node:path';
      import {CacheCoalescer} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/cache/cache-coalescer.js')).href)};
      import {RedisRuntime} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/cache/redis-runtime.js')).href)};
      import {parseEnv} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'config/env.js')).href)};
      import {createDatabaseContext} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/db/prisma.js')).href)};
      import {startServer} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'server.js')).href)};
      import {createLogger} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/observability/logger.js')).href)};
      const cfg=JSON.parse(readFileSync(${JSON.stringify(api.privateConfig)},'utf8'));
      const instanceId=process.env.SPEC009_INSTANCE_ID,runId=process.env.SPEC009_RUN_ID;
      const deadline=performance.now()+5000;
      while(!existsSync(cfg.registration)&&performance.now()<deadline) await delay(10);
      if(!existsSync(cfg.registration)||readFileSync(cfg.registration,'utf8')!==instanceId||runId!==cfg.shared.SPEC009_RUN_ID) process.exit(2);
      Object.assign(process.env,cfg.shared,{SPEC009_INSTANCE_ID:instanceId,API_PORT:String(cfg.port)});
      const env=parseEnv(process.env);
      async function barrier(phase) {
        const arm=cfg.control+'.arm';
        if(!existsSync(arm)) return;
        const plan=JSON.parse(readFileSync(arm,'utf8'));if(plan.phase!==phase)return;
        renameSync(arm,cfg.control+'.active');
        writeFileSync(cfg.control+'.arrived.tmp',JSON.stringify({phase,pid:process.pid,instanceId}));renameSync(cfg.control+'.arrived.tmp',cfg.control+'.arrived');
        const end=performance.now()+750;
        while(!existsSync(cfg.control+'.release')&&performance.now()<end)await delay(1);
        if(!existsSync(cfg.control+'.release'))throw Error('TEST_BARRIER_NOT_RELEASED');
        for(const suffix of ['.active','.release']){try{unlinkSync(cfg.control+suffix)}catch{}}
        return plan;
      }
      const coalesce=CacheCoalescer.prototype.load;
      CacheCoalescer.prototype.load=function(key,origin){
        const result=coalesce.call(this,key,origin);
        if(this.snapshot().followers>0)writeFileSync(cfg.control+'.follower','FOLLOWER');
        return result;
      };
      const command=RedisRuntime.prototype.command;
      RedisRuntime.prototype.command=async function(args,budget){
        const plan=args[0]==='EVAL'&&args[5]==='publish'?await barrier('publish'):undefined;
        const result=await command.call(this,args,budget);
        if(args[0]==='GET')await barrier('get');
        if(plan?.fault==='ack-lost')throw Error('TEST_ACK_LOST_AFTER_REAL_PUBLISH');
        return result;
      };

      let ordinal=0,closing=false;
      const db=createDatabaseContext(env.DATABASE_URL,{resources:{runId,instanceId,verifyClosed:async(identity)=>{
        if(closing) return false;
        const filename=path.join(cfg.proofDirectory,instanceId+'-'+(++ordinal));
        const tmp=filename+'.tmp';writeFileSync(tmp,JSON.stringify({instanceId,identity,expiresAt:Date.now()+1000}),{mode:0o600});renameSync(tmp,filename+'.request');
        const end=performance.now()+1000;
        while(!existsSync(filename+'.reply')&&performance.now()<end) await delay(10);
        const result=existsSync(filename+'.reply')&&readFileSync(filename+'.reply','utf8')==='CLOSED';
        for(const suffix of ['.request','.reply']) {try{unlinkSync(filename+suffix)}catch{}}
        return result;
      }}});
      const transaction=db.prisma.$transaction.bind(db.prisma);
      db.prisma.$transaction=(work,opts)=>{
        if(typeof work!=='function'||opts?.isolationLevel!=='RepeatableRead')return transaction(work,opts);
        return (async()=>{await barrier('origin');return transaction(async(tx)=>{
          const read=tx.$queryRaw.bind(tx);
          const instrumented=new Proxy(tx,{get(target,key){
            if(key==='$queryRaw')return async(...args)=>{
              const result=await read(...args);
              const query=args[0]?.text||args[0]?.sql||args[0]?.join?.('')||'';
              if(query.includes('cache_generations'))await barrier('snapshot');
              if(/FROM\\s+(specialties|consultation_rooms)/i.test(query)&&/LIMIT/i.test(query))await barrier('page');
              return result;
            };
            const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
          }});
          return work(instrumented);
        },opts);})();
      };
      await db.prisma.$connect();
      const bootstrap=await db.resources.scope('foreground',async()=>{
        const sql=await db.pool.connect();try {
          const row=(await sql.query('SELECT (SELECT count(*)::int FROM cache_generations WHERE establishment_id=$1) AS generations,(SELECT count(*)::int FROM report_admission_guard WHERE establishment_id=$1) AS guards',[cfg.hraId])).rows[0];
          if(row.generations!==67||row.guards!==4) throw Error('Bootstrap incomplete');return row;
        } finally {sql.release();}
      });
      const started=startServer({env,db,logger:createLogger({level:'silent'})});
      await new Promise((resolve,reject)=>{started.server.once('error',reject);if(started.server.listening)resolve();else started.server.once('listening',resolve)});
      const address=started.server.address();
      if(!address||address.address!=='127.0.0.1'||address.port!==cfg.port) throw Error('Listener identity');
      if(cfg.fault) {await started.close();process.exit(23);}
      const ready={runId,instanceId,pid:process.pid,host:address.address,port:address.port,url:'http://'+address.address+':'+address.port,node:process.versions.node,buildDigest:cfg.buildDigest,configurationProof:createHmac('sha256',cfg.handshakeKey).update(JSON.stringify(cfg.shared)).digest('hex'),bootstrap};
      writeFileSync(cfg.ready+'.tmp',JSON.stringify(ready),{mode:0o600});renameSync(cfg.ready+'.tmp',cfg.ready);
      const timer=setInterval(()=>{if(!closing&&existsSync(cfg.stop)){closing=true;clearInterval(timer);void started.close().then(()=>{writeFileSync(cfg.closed,'CLOSED');process.exit(0)}).catch(()=>process.exit(1));}},20);
    `,
      { mode: 0o600 },
    );
    return {
      ...api,
      entryDigest: sha(readFileSync(api.entry)),
      privateDigest: sha(readFileSync(api.privateConfig)),
    };
  });
  const planPath = path.join(root, 'apis-plan.json');
  write(planPath, {
    node: process.execPath,
    buildRoot,
    inventoryPath,
    buildDigest,
    configurationProof,
    establishmentId: f.hraId,
    instances,
  });
  await f.supervise(
    `Write-Spec009Event -Manifest $m -Context $c -Type 'API_BOOTSTRAP' -Data @{generations=67;guards=4}
    Write-Spec009Event -Manifest $m -Context $c -Type 'API_PLAN' -Data @{path=$p.path;digest=$p.digest}`,
    { path: planPath, digest: sha(readFileSync(planPath)) },
  );
  let blocker: Server | undefined;
  if (options.fault === 'second-port') {
    blocker = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve, reject) => {
      blocker!.once('error', reject);
      blocker!.listen(instances[1]!.port, '127.0.0.1', () => resolve());
    });
  }
  let proofWork: Promise<void> | undefined,
    proofClosed = false;
  const proofTimer = setInterval(() => {
    if (proofWork || proofClosed) return;
    proofWork = (async () => {
      for (const name of readdirSync(proofDirectory).filter((n) =>
        /^[a-f0-9-]{36}-\d+\.request$/.test(n),
      )) {
        const request = JSON.parse(readFileSync(path.join(proofDirectory, name), 'utf8'));
        const requestPath = path.join(proofDirectory, name);
        unlinkSync(requestPath);
        if (Date.now() >= request.expiresAt) continue;
        let closed = false;
        try {
          closed = await f.proveBackendClosed(request.instanceId, request.identity);
        } catch {
          /* Retain uncertainty. */
        }
        if (Date.now() >= request.expiresAt) continue;
        const reply = path.join(proofDirectory, name.replace(/\.request$/, '.reply'));
        writeFileSync(reply + '.tmp', closed ? 'CLOSED' : 'PENDING', { mode: 0o600 });
        renameSync(reply + '.tmp', reply);
      }
    })().finally(() => {
      proofWork = undefined;
    });
    void proofWork.catch(() => {});
  }, 25);
  let acknowledgements: ApiInstance[] = [];
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      for (const api of instances) writeFileSync(api.stop, 'STOP', { mode: 0o600 });
      // Graceful shutdown first; identity-checked kill remains the bounded fallback.
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline && !instances.every((api) => existsSync(api.closed)))
        await delay(25);
      await f.supervise('Stop-Spec009Processes -Manifest $m -Context $c');
      if (blocker) {
        await new Promise<void>((resolve) => blocker!.close(() => resolve()));
        blocker = undefined;
      }
      proofClosed = true;
      clearInterval(proofTimer);
      await proofWork;
      for (const file of privateFiles) writeFileSync(file, '', { mode: 0o600 });
    })());
  const observeClosed = async () => {
    const processes = Number(
      await f.supervise(`$alive=0
      foreach($event in @(Get-Spec009Events -Manifest $m -Context $c | Where-Object { $_.type -eq 'PROCESS_CREATED' })) {
        $child=Get-Process -Id $event.data.pid -ErrorAction SilentlyContinue
        if($child -and -not $child.HasExited -and (Get-Spec009ProcessStamp $child) -ceq $event.data.started) {$alive++}
      }; $alive`),
    );
    let listeners = 0;
    for (const api of instances) {
      const open = await new Promise<boolean>((resolve) => {
        const socket = createConnection({ host: api.host, port: api.port });
        socket.once('connect', () => {
          socket.destroy();
          resolve(true);
        });
        socket.once('error', () => resolve(false));
        socket.setTimeout(250, () => {
          socket.destroy();
          resolve(true);
        });
      });
      if (open) listeners++;
    }
    const backends = (
      await f.client.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name LIKE 'spec009-pool:%' OR application_name LIKE 'spec009-notify:%'`,
      )
    ).rows[0].n as number;
    return { processes, listeners, backends };
  };
  try {
    acknowledgements = JSON.parse(
      await f.supervise('Start-Spec009TwoApis -Manifest $m -Context $c -PlanPath $p.path', {
        path: planPath,
      }),
    );
  } catch (error) {
    await close();
    const firstReady = existsSync(instances[0]!.ready);
    const rollback = { firstReady, ...(await observeClosed()) };
    throw Object.assign(
      new Error(
        `Owned two-API startup failed; rollback observed: ${error instanceof Error ? error.message : 'unknown'}`,
      ),
      { rollback },
    );
  }
  return {
    instances: acknowledgements.map((api) => ({ ...api, origin: shared.WEB_BASE_URL })),
    operationsPath: path.join(root, 'operations.ndjson'),
    close,
    observeClosed,
    arm: (
      phase: 'get' | 'publish' | 'snapshot' | 'page' | 'origin',
      index = 0,
      fault?: 'ack-lost',
    ) => {
      if (!Number.isInteger(index) || index < 0 || index > 1)
        throw new Error('Exact API slot required');
      const control = path.join(controlDirectory, String(index));
      if (existsSync(control + '.arm') || existsSync(control + '.active'))
        throw new Error('One bounded barrier per API');
      if (existsSync(control + '.release')) unlinkSync(control + '.release');
      if (existsSync(control + '.follower')) unlinkSync(control + '.follower');
      if (existsSync(control + '.arrived')) unlinkSync(control + '.arrived');
      write(control + '.arm', { phase, fault });
      return {
        wait: async () => {
          const end = performance.now() + 1500;
          while (!existsSync(control + '.arrived') && performance.now() < end) await delay(5);
          if (!existsSync(control + '.arrived'))
            throw new Error('CACHE_' + phase.toUpperCase() + '_BARRIER_ABSENT');
          return JSON.parse(readFileSync(control + '.arrived', 'utf8')) as {
            phase: string;
            pid: number;
            instanceId: string;
          };
        },
        arrived: () => existsSync(control + '.arrived'),
        follower: async () => {
          const end = performance.now() + 500;
          while (!existsSync(control + '.follower') && performance.now() < end) await delay(1);
          if (!existsSync(control + '.follower')) throw new Error('COALESCED_FOLLOWER_ABSENT');
        },
        cancel: () => {
          if (existsSync(control + '.arm')) unlinkSync(control + '.arm');
          writeFileSync(control + '.release', 'RELEASE', { mode: 0o600 });
        },
        release: () => writeFileSync(control + '.release', 'RELEASE', { mode: 0o600 }),
      };
    },
    proveReusedPidRejected: async () => {
      const result =
        await f.supervise(`$receipt=@(Get-Spec009Events -Manifest $m -Context $c | Where-Object { $_.type -eq 'PROCESS_CREATED' })[0].data
        $child=Get-Process -Id $receipt.pid -ErrorAction Stop
        Assert-Spec009ProcessIdentity -Child $child -Identity $receipt
        $receipt.started='different-birth-for-same-pid'
        $rejected=$false
        try { Assert-Spec009ProcessIdentity -Child $child -Identity $receipt } catch { $rejected=$true }
        Assert-Spec009Condition ($rejected -and -not $child.HasExited) 'RECYCLED_PID_WAS_NOT_REJECTED'
        'REJECTED_WITHOUT_SIGNAL'`);
      return result === 'REJECTED_WITHOUT_SIGNAL';
    },
  };
}

/** One sequential maintenance connection, closed before opening either API.
 * Reuses the normal seed and real account/session constraints; no personal env. */
export async function withSpec009Oracle<T>(
  f: Fixture,
  work: (prisma: PrismaClient) => Promise<T>,
): Promise<T> {
  await f.verifyTarget(f.connection);
  const pool = new Pool({
    connectionString: f.connection,
    max: 1,
    connectionTimeoutMillis: 1000,
    application_name: 'spec009-maintenance-oracle',
  });
  pool.on('error', () => {});
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    return await work(prisma);
  } finally {
    await prisma.$disconnect();
    await pool.end();
    const remaining = await f.client.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name='spec009-maintenance-oracle'",
    );
    assert.equal(remaining.rows[0].n, 0, 'Oracle closure not proved');
  }
}
export async function seedSpec009Actors(f: Fixture) {
  return withSpec009Oracle(f, async (prisma) => {
    await seedSyntheticData(prisma);
    const password = 'Synthetic-spec009-only-password!';
    const passwordHash = await hashPassword(password);
    const create = async (role: 'PACIENTE' | 'ADMIN_SEGURIDAD', tag = role.toLowerCase()) => {
      const account = await prisma.digitalAccount.create({
        data: {
          email: tag + '@synthetic.hra.local',
          passwordHash,
          status: 'ACTIVE',
          contactVerifiedAt: new Date(),
          mfaStatus: role === 'PACIENTE' ? 'NOT_REQUIRED' : 'ENABLED',
          accountRoles: { create: { role: { connect: { code: role } } } },
        },
      });
      const token = generateOpaqueToken();
      const session = await prisma.session.create({
        data: {
          accountId: account.id,
          tokenHash: token.tokenHash,
          authLevel: role === 'PACIENTE' ? 'STANDARD' : 'MFA_VERIFIED',
          idleExpiresAt: new Date(Date.now() + 1800000),
          absoluteExpiresAt: new Date(Date.now() + 14400000),
        },
      });
      return {
        accountId: account.id,
        sessionId: session.id,
        cookie: 'hra_sid=' + token.rawToken,
        password,
        email: account.email,
      };
    };
    return {
      patient: await create('PACIENTE'),
      patient2: await create('PACIENTE', 'patient-second'),
      admin: await create('ADMIN_SEGURIDAD'),
    };
  });
}

export async function spec009Exchange(
  api: ApiInstance,
  cookie: string,
  route: string,
  method = 'GET',
  body?: unknown,
) {
  const headers: Record<string, string> = { cookie, 'x-correlation-id': crypto.randomUUID() };
  if (method !== 'GET' && method !== 'HEAD') {
    const csrf = await fetch(api.url + '/api/v1/auth/csrf-token', {
      headers: { cookie },
      signal: AbortSignal.timeout(3000),
    });
    if (csrf.status !== 200) throw new Error('Synthetic CSRF setup rejected');
    headers.cookie = [cookie, ...csrf.headers.getSetCookie().map((c) => c.split(';')[0])].join(
      '; ',
    );
    headers['x-csrf-token'] = ((await csrf.json()) as { csrfToken: string }).csrfToken;
    headers.origin = api.origin ?? api.url;
    headers['content-type'] = 'application/json';
    headers['idempotency-key'] = crypto.randomUUID();
  }
  const reply = await fetch(api.url + '/api/v1' + route, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  return {
    status: reply.status,
    headers: reply.headers,
    body: (await reply.json()) as Record<string, unknown>,
  };
}
export async function waitSpec009Envelope(f: Fixture, family: 'specialties' | 'rooms' | 'offer') {
  const end = performance.now() + 1600;
  do {
    const keys = (await f.redis!.command([
      'KEYS',
      `hra:spec009:${f.runId}:v1:${family}:*`,
    ])) as string[];
    const payload = keys.filter((k) => !k.endsWith(':publish'));
    if (payload.length) return payload;
    await delay(10);
  } while (performance.now() < end);
  throw new Error('CACHE_ENVELOPE_NOT_PUBLISHED');
}
