import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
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
import {
  seedSyntheticData,
  seedSyntheticReferralOrigins,
} from '../../prisma/seeds/synthetic.seed.js';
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
    databaseClock?: boolean;
    traceContention?: boolean;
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
      databaseClock: options.databaseClock ?? false,
      traceContention: options.traceContention ?? false,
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
      import {Prisma} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'generated/prisma/client.js')).href)};
      import {CacheCoalescer} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/cache/cache-coalescer.js')).href)};
      import {RedisRuntime} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/cache/redis-runtime.js')).href)};
      import {parseEnv} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'config/env.js')).href)};
      import {createDatabaseContext} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/db/prisma.js')).href)};
      import {startServer} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'server.js')).href)};
      import {createLogger} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/observability/logger.js')).href)};
      import {getCorrelationId} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/observability/correlation.js')).href)};
      import {SessionService} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'modules/auth/session.service.js')).href)};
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
      // Private TEST diagnostics for the T049 hypothesis, no production observer,
      // SQL text/parameters, additional connection or change to admission budgets.
      let tracing=false;const traces=new Map();
      function traceRow(){const id=getCorrelationId();if(!tracing||!id)return;
        if(!traces.has(id)){if(traces.size>=128)throw Error('TEST_TRACE_BOUND');traces.set(id,{id,metrics:{},sql:{}})}return traces.get(id)}
      function record(row,key,ms,failed=false,sql=false){if(!row)return;const map=sql?row.sql:row.metrics;
        const v=map[key]??={count:0,totalMs:0,maxMs:0,failed:0};v.count++;v.totalMs+=ms;v.maxMs=Math.max(v.maxMs,ms);if(failed)v.failed++}
      function timed(target,key,label){const original=target[key];target[key]=async function(...args){
        const row=traceRow(),at=performance.now();let failed=false;try{return await original.apply(this,args)}catch(e){failed=true;throw e}finally{record(row,label,performance.now()-at,failed)}}}
      if(cfg.traceContention){
        timed(db.resources,'reserve','sqlAdmission');timed(db.resources,'acquireHttp','httpAdmission');
        timed(SessionService.prototype,'validateSession','validateSession');
        const connect=db.pool.connect.bind(db.pool);
        db.pool.connect=(callback)=>{const row=traceRow(),at=performance.now();const result=connect().then(client=>{
          record(row,'checkout',performance.now()-at);return client;
        },error=>{record(row,'checkout',performance.now()-at,true);throw error});
          if(callback){void result.then(client=>callback(undefined,client,client.release),error=>callback(error));return}return result};
        db.pool.on('connect',client=>{
          const query=client.query.bind(client);let began,locked;
          client.query=(...args)=>{
            const row=traceRow(),at=performance.now(),text=typeof args[0]==='string'?args[0]:args[0]?.text??'';
            const normalized=text.trim().toUpperCase();
            const kind=normalized.startsWith('BEGIN')?'BEGIN':normalized.startsWith('COMMIT')?'COMMIT':normalized.startsWith('ROLLBACK')?'ROLLBACK':
              /hra_establishment/i.test(text)&&/FOR UPDATE/i.test(text)?'HRA_LOCK':
              /sessions|digital_accounts|account_roles|role_permissions|permission_grants/i.test(text)?'AUTH':
              /WITH.*policy/s.test(text)||/candidates|availability_slots/i.test(text)?'OFFER':
              /security_audit_logs/i.test(text)?'AUDIT':'OTHER';
            if(kind==='BEGIN')began={at,row};
            let finished=false;const done=(failed)=>{if(finished)return;finished=true;const end=performance.now();record(row,kind,end-at,failed,true);if(locked&&kind!=='HRA_LOCK')record(row,'held:'+kind,end-at,failed);
              if(kind==='HRA_LOCK'&&!failed)locked={at:end,row};
              if(kind==='COMMIT'||kind==='ROLLBACK'){if(began)record(began.row,'transaction',end-began.at,failed);if(locked)record(locked.row,'hraHeld',end-locked.at,failed);began=locked=undefined}};
            const last=args.length-1,callback=typeof args[last]==='function'?args[last]:undefined;
            if(callback)args[last]=(...reply)=>{done(Boolean(reply[0]));return callback(...reply)};
            try{const result=query(...args);if(!callback&&result?.then)return result.then(value=>{done(false);return value},error=>{done(true);throw error});return result}catch(error){done(true);throw error}
          };
        });
      }
      const transaction=db.prisma.$transaction.bind(db.prisma);
      db.prisma.$transaction=(work,opts)=>{
        if(typeof work!=='function')return transaction(work,opts);
        return (async()=>{if(opts?.isolationLevel==='RepeatableRead')await barrier('origin');const committed=await transaction(async(tx)=>{
          const read=tx.$queryRaw.bind(tx);
          const instrumented=new Proxy(tx,{get(target,key){
            if(key==='$queryRaw')return async(...args)=>{
              const query=args[0]?.text||args[0]?.sql||args[0]?.join?.('')||'';
              const result=cfg.databaseClock && query.trim()==='SELECT clock_timestamp() AS now'?await read(Prisma.raw('SELECT observed_at AS now FROM spec009_test_clock')):await read(...args);
              if(opts?.isolationLevel==='RepeatableRead'&&query.includes('cache_generations'))await barrier('snapshot');
              if(/FROM\\s+(specialties|consultation_rooms)/i.test(query)&&/LIMIT/i.test(query))await barrier('page');
              return result;
            };
            const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
          }});
          return work(instrumented);
        },opts);
        if(existsSync(cfg.control+'.commit-ack')&&committed?.body?.appointmentId&&[200,201].includes(committed.status)){unlinkSync(cfg.control+'.commit-ack');throw Error('TEST_COMMIT_ACK_LOST_AFTER_DURABLE_TRANSACTION');}
        return committed;})();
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
      const timer=setInterval(()=>{
        if(cfg.traceContention&&existsSync(cfg.control+'.trace-start')){unlinkSync(cfg.control+'.trace-start');traces.clear();tracing=true;writeFileSync(cfg.control+'.trace-ready','READY')}
        if(cfg.traceContention&&existsSync(cfg.control+'.trace-stop')){unlinkSync(cfg.control+'.trace-stop');tracing=false;writeFileSync(cfg.control+'.trace.json',JSON.stringify([...traces.values()]),{mode:0o600})}
        if(!closing&&existsSync(cfg.stop)){closing=true;clearInterval(timer);void started.close().then(()=>{writeFileSync(cfg.closed,'CLOSED');process.exit(0)}).catch(()=>process.exit(1));}},20);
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
    traceStart: async () => {
      if (!options.traceContention) throw new Error('Private TEST tracing required');
      for (const index of [0, 1]) {
        const file = path.join(controlDirectory, String(index));
        for (const suffix of ['.trace-ready', '.trace.json'])
          if (existsSync(file + suffix)) unlinkSync(file + suffix);
        writeFileSync(file + '.trace-start', 'START', { mode: 0o600 });
      }
      const end = performance.now() + 1500;
      while (
        ![0, 1].every((index) => existsSync(path.join(controlDirectory, index + '.trace-ready'))) &&
        performance.now() < end
      )
        await delay(5);
      assert.ok(
        [0, 1].every((index) => existsSync(path.join(controlDirectory, index + '.trace-ready'))),
        'Trace start not acknowledged',
      );
    },
    traceStop: async () => {
      if (!options.traceContention) throw new Error('Private TEST tracing required');
      for (const index of [0, 1])
        writeFileSync(path.join(controlDirectory, index + '.trace-stop'), 'STOP', { mode: 0o600 });
      const end = performance.now() + 1500;
      while (
        ![0, 1].every((index) => existsSync(path.join(controlDirectory, index + '.trace.json'))) &&
        performance.now() < end
      )
        await delay(5);
      return [0, 1].flatMap(
        (index) =>
          JSON.parse(readFileSync(path.join(controlDirectory, index + '.trace.json'), 'utf8')) as {
            id: string;
            metrics: Record<
              string,
              { count: number; totalMs: number; maxMs: number; failed: number }
            >;
            sql: Record<string, { count: number; totalMs: number; maxMs: number; failed: number }>;
          }[],
      );
    },
    injectCommitAck: (index = 0) => {
      if (index !== 0 && index !== 1) throw new Error('Exact API slot required');
      writeFileSync(path.join(controlDirectory, String(index) + '.commit-ack'), 'ONCE', {
        mode: 0o600,
      });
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
  const applicationName = 'spec009-maintenance-oracle:' + randomUUID();
  const identities: { pid: number; started: string }[] = [];
  const identifying: Promise<void>[] = [];
  const pool = new Pool({
    connectionString: f.connection,
    max: 1,
    connectionTimeoutMillis: 1000,
    application_name: applicationName,
  });
  pool.on('error', () => {});
  pool.on('connect', (client) => {
    const identity = client
      .query<{ pid: number; started: string }>(
        'SELECT pg_backend_pid() AS pid,backend_start::text AS started FROM pg_stat_activity WHERE pid=pg_backend_pid()',
      )
      .then((result) => {
        assert.equal(result.rows.length, 1, 'Oracle identity missing');
        identities.push(result.rows[0]!);
        assert.ok(identities.length <= 4, 'Oracle identity bound');
      });
    identifying.push(identity);
    void identity.catch(() => {});
  });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    return await work(prisma);
  } finally {
    // Local end is not remote closure. Reobserve only this incarnation using
    // the original 1s connection/cleanup budget, starting BEFORE local close.
    const deadline = performance.now() + 1000;
    await prisma.$disconnect();
    await pool.end();
    await Promise.all(identifying);
    let remaining = -1;
    do {
      const observation = {
        text: 'SELECT count(s.pid)::int AS n,count(e.pid)::int AS matched FROM pg_stat_activity s LEFT JOIN unnest($2::int[],$3::timestamptz[]) AS e(pid,started) ON s.pid=e.pid AND s.backend_start=e.started WHERE s.application_name=$1',
        values: [applicationName, identities.map((i) => i.pid), identities.map((i) => i.started)],
        query_timeout: Math.max(1, Math.ceil(deadline - performance.now())),
      };
      const observed = await f.client.query(observation);
      remaining = observed.rows[0].n;
      assert.equal(observed.rows[0].matched, remaining, 'Unknown oracle incarnation');
      if (remaining === 0) break;
      if (performance.now() < deadline) await delay(5);
    } while (performance.now() < deadline);
    assert.equal(remaining, 0, 'Oracle closure not proved');
  }
}
export async function seedSpec009Actors(f: Fixture, patientCount = 2) {
  if (!Number.isInteger(patientCount) || patientCount < 2 || patientCount > 128)
    throw new Error('Bounded synthetic population required');
  return withSpec009Oracle(f, async (prisma) => {
    await seedSyntheticData(prisma);
    const password = 'Synthetic-spec009-only-password!';
    const passwordHash = await hashPassword(password);
    const create = async (
      role: 'PACIENTE' | 'ADMIN_SEGURIDAD' | 'ADMISION_HRA',
      tag = role.toLowerCase(),
    ) => {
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
    const patients = [await create('PACIENTE'), await create('PACIENTE', 'patient-second')];
    for (let i = 2; i < patientCount; i++) patients.push(await create('PACIENTE', 'patient-' + i));
    const admin = await create('ADMIN_SEGURIDAD'),
      admission = await create('ADMISION_HRA');
    const reviewer = await create('ADMISION_HRA', 'reviewer');
    for (const [i, actor] of patients.entries()) {
      const record = await prisma.hospitalRecord.create({
        data: {
          syntheticDni: '98' + String(i).padStart(6, '0'),
          hraHistoryCode: 'HRA-SYN-S009-' + i,
          fullName: 'Paciente sintetico ' + i,
          isSynthetic: true,
          dataSource: 'DEMO_SEED',
        },
      });
      await prisma.accountHospitalLink.create({
        data: {
          accountId: actor.accountId,
          hospitalRecordId: record.id,
          linkedByAccountId: admission.accountId,
          reason: 'Fixture TEST sintetica',
        },
      });
      await prisma.$executeRaw`INSERT INTO appointment_demo_eligibility(id,patient_id,modality,decision,valid_from,fixture_ref) VALUES(gen_random_uuid(),${record.id}::uuid,'SIS','ELIGIBLE',clock_timestamp()-interval '1 day','SPEC009_TEST')`;
    }
    await seedSyntheticReferralOrigins(prisma);
    await prisma.referralScope.createMany({
      data: [
        ...['read_work', 'receive', 'schedule', 'record_return', 'close'].map((action) => ({
          accountId: admission.accountId,
          establishmentId: f.hraId,
          action,
        })),
        ...['read_work', 'start_review', 'decide'].map((action) => ({
          accountId: reviewer.accountId,
          establishmentId: f.hraId,
          action,
        })),
      ],
    });
    await prisma.reportScope.createMany({
      data: (
        ['appointments_read', 'appointments_export', 'referrals_read', 'referrals_export'] as const
      ).map((action) => ({
        accountId: admission.accountId,
        establishmentId: f.hraId,
        action,
        generation: randomUUID(),
        updatedAt: new Date(),
      })),
    });
    return { patient: patients[0]!, patient2: patients[1]!, patients, admin, admission, reviewer };
  });
}

export async function prepareSpec009Write(api: ApiInstance, cookie: string) {
  const headers: Record<string, string> = { cookie };
  const csrf = await fetch(api.url + '/api/v1/auth/csrf-token', {
    headers: { cookie },
    signal: AbortSignal.timeout(3000),
  });
  if (csrf.status !== 200) throw new Error('Synthetic CSRF setup rejected: ' + csrf.status);
  headers.cookie = [cookie, ...csrf.headers.getSetCookie().map((c) => c.split(';')[0])].join('; ');
  headers['x-csrf-token'] = ((await csrf.json()) as { csrfToken: string }).csrfToken;
  headers.origin = api.origin ?? api.url;
  headers['content-type'] = 'application/json';
  return headers;
}
export async function spec009Exchange(
  api: ApiInstance,
  cookie: string,
  route: string,
  method = 'GET',
  body?: unknown,
  options: { key?: string; prepared?: Record<string, string> } = {},
) {
  const headers: Record<string, string> =
    method !== 'GET' && method !== 'HEAD'
      ? { ...(options.prepared ?? (await prepareSpec009Write(api, cookie))) }
      : { cookie };
  headers['x-correlation-id'] = randomUUID();
  if (method !== 'GET' && method !== 'HEAD')
    headers['idempotency-key'] = options.key ?? randomUUID();
  const reply = await fetch(api.url + '/api/v1' + route, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  return {
    status: reply.status,
    headers: reply.headers,
    body: reply.headers.get('content-type')?.includes('application/json')
      ? ((await reply.json()) as Record<string, unknown>)
      : { text: await reply.text() },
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

export async function publishSpec009Offer(
  f: Fixture,
  apis: { instances: ApiInstance[] },
  actors: Awaited<ReturnType<typeof seedSpec009Actors>>,
  capacity = 3,
) {
  const room = (
    await f.client.query(
      "SELECT id,specialty_id FROM consultation_rooms WHERE code='CONS-101' AND is_active",
    )
  ).rows[0];
  if (!room) throw new Error('Synthetic seed room absent');
  const [{ day }] = (
    await f.client.query(
      "WITH d AS(SELECT (clock_timestamp() AT TIME ZONE 'America/Lima')::date+1 AS at) SELECT (CASE WHEN extract(isodow FROM at)=7 THEN at+1 ELSE at END)::text AS day FROM d",
    )
  ).rows;
  const send = async (route: string, method: string, body: unknown, status: number) => {
    const reply = await spec009Exchange(
      apis.instances[0]!,
      actors.admission.cookie,
      route,
      method,
      body,
    );
    if (reply.status !== status)
      throw new Error(
        'Synthetic offer setup rejected: ' +
          route +
          ' ' +
          reply.status +
          ' ' +
          String(reply.body.code ?? ''),
      );
    return reply.body;
  };
  const physician = await send(
    '/admin/scheduling/physicians',
    'POST',
    {
      code: 'MED-SYN-S009',
      displayName: 'Medico sintetico SPEC009',
      specialtyIds: [room.specialty_id],
    },
    201,
  );
  await send(
    '/admin/scheduling/physicians/' + physician.id + '/availability',
    'PUT',
    {
      expectedVersion: physician.version,
      reasonCode: 'SCHEDULE_CORRECTION',
      windows: [{ date: day, startLocal: '08:00', endLocal: '12:00' }],
    },
    200,
  );
  const draft = await send(
    '/admin/scheduling/schedules',
    'POST',
    {
      date: day,
      shiftCode: 'AM',
      physicianId: physician.id,
      specialtyId: room.specialty_id,
      roomId: room.id,
      startLocal: '08:00',
      endLocal: '09:00',
      capacity,
    },
    201,
  );
  await send(
    '/admin/scheduling/schedules/' + draft.id + '/publish',
    'POST',
    { expectedVersion: draft.version, reasonCode: 'SCHEDULE_CORRECTION' },
    200,
  );
  const path = '/scheduling/availability?date=' + day + '&physicianId=' + physician.id;
  const slots = (
    await f.client.query(
      'SELECT id,starts_at FROM availability_slots WHERE schedule_id=$1 ORDER BY starts_at,id',
      [draft.id],
    )
  ).rows;
  return {
    path,
    day,
    roomId: String(room.id),
    specialtyId: String(room.specialty_id),
    physicianId: String(physician.id),
    scheduleId: String(draft.id),
    slots: slots as { id: string; starts_at: Date }[],
  };
}
export async function prepareSpec009Clock(f: Fixture) {
  await f.client.query(
    'CREATE TABLE spec009_test_clock(observed_at timestamptz NOT NULL); INSERT INTO spec009_test_clock SELECT clock_timestamp()',
  );
}

/** Legal SQL fixture clone with distinct deterministic shard. Constraints and
 * generation triggers remain enabled, including deferred cross-row checks. */
export async function cloneSpec009Schedule(f: Fixture, source: string) {
  const shard = (id: string) =>
    createHash('md5').update(id.toLowerCase()).digest().readUInt32BE(0) % 64;
  const id = ['00000000-0000-4000-8000-000000000001', 'ffffffff-ffff-4fff-bfff-ffffffffffff'].find(
    (id) => shard(id) !== shard(source),
  );
  if (!id) throw new Error('Distinct deterministic shard unavailable');
  const revision = randomUUID();
  await f.client.query('BEGIN');
  try {
    await f.client.query(
      'INSERT INTO schedules(id,establishment_id,current_revision_id,state) SELECT $1,establishment_id,$2,state FROM schedules WHERE id=$3',
      [id, revision, source],
    );
    await f.client.query(
      "INSERT INTO schedule_revisions(id,schedule_id,revision,policy_id,shift_id,physician_id,specialty_id,room_id,local_date,starts_at,ends_at,capacity) SELECT $1,$2,1,policy_id,shift_id,physician_id,specialty_id,room_id,local_date,starts_at+interval '2 hours',ends_at+interval '2 hours',capacity FROM schedule_revisions WHERE id=(SELECT current_revision_id FROM schedules WHERE id=$3)",
      [revision, id, source],
    );
    const slots = (
      await f.client.query(
        'SELECT id FROM availability_slots WHERE schedule_id=$1 ORDER BY starts_at,id',
        [source],
      )
    ).rows;
    const destination: string[] = [];
    for (const [ordinal, slot] of slots.entries()) {
      const slotId = randomUUID();
      destination.push(slotId);
      await f.client.query(
        "INSERT INTO availability_slots(id,schedule_id,physician_id,specialty_id,room_id,starts_at,ends_at) SELECT $1,$2,physician_id,specialty_id,room_id,starts_at+interval '2 hours',ends_at+interval '2 hours' FROM availability_slots WHERE id=$3",
        [slotId, id, slot.id],
      );
      await f.client.query(
        'INSERT INTO schedule_revision_slots(schedule_id,revision_id,slot_id,ordinal) VALUES($1,$2,$3,$4)',
        [id, revision, slotId, ordinal],
      );
    }
    await f.client.query(
      "INSERT INTO schedule_occupancies(schedule_id,physician_id,room_id,starts_at,ends_at) SELECT $1,physician_id,room_id,starts_at+interval '2 hours',ends_at+interval '2 hours' FROM schedule_occupancies WHERE schedule_id=$2",
      [id, source],
    );
    await f.client.query('SET CONSTRAINTS ALL IMMEDIATE');
    await f.client.query('COMMIT');
    return { scheduleId: id, slots: destination, shards: [shard(source), shard(id)] };
  } catch (error) {
    await f.client.query('ROLLBACK');
    throw error;
  }
}
