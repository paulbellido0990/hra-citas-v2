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
    observeCache?: boolean;
    manualWorkers?: boolean;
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
      observeCache: options.observeCache ?? false,
      manualWorkers: options.manualWorkers ?? false,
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
      import {CacheAside} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/cache/cache-aside.js')).href)};
      import {CachePublisher} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/cache/cache-publisher.js')).href)};
      import {RedisRuntime} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/cache/redis-runtime.js')).href)};
      import {parseEnv} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'config/env.js')).href)};
      import {createDatabaseContext} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/db/prisma.js')).href)};
      import {startServer} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'server.js')).href)};
      import {createLogger} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/observability/logger.js')).href)};
      import {getCorrelationId} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'shared/observability/correlation.js')).href)};
      import {SessionService} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'modules/auth/session.service.js')).href)};
      import {LoginService} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'modules/auth/login.service.js')).href)};
      import {ReportAdmissionGuardService} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'modules/reports/report-admission-guard.service.js')).href)};
      import {NotificationWorker} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'modules/notifications/notification-worker.js')).href)};
      import {sweepAppointmentImpacts} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'modules/appointments/appointment-impact-sweep.js')).href)};
      import {AuditRepository} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'modules/audit/audit.repository.js')).href)};
      import {NotificationSourceRepository} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'modules/notifications/notification-source.repository.js')).href)};
      import {NotificationResourceSession} from ${JSON.stringify(pathToFileURL(path.join(buildRoot, 'modules/notifications/notification-resource-session.js')).href)};
      const notifyCommit=NotificationResourceSession.prototype.commit;
      NotificationResourceSession.prototype.commit=async function(){await barrier('notification-before-commit');await notifyCommit.call(this);await barrier('notification-commit')};
      let ownedWorker;
      const workerStart=NotificationWorker.prototype.start;
      NotificationWorker.prototype.start=function(){ownedWorker=this;if(!cfg.manualWorkers)return workerStart.call(this)};
      const cfg=JSON.parse(readFileSync(${JSON.stringify(api.privateConfig)},'utf8'));
      if(cfg.observeCache){
        process.on('uncaughtExceptionMonitor',error=>writeFileSync(cfg.control+'.fatal',JSON.stringify({name:error?.name,duplicateRelease:error?.message==='SQL lease already returned.',frames:String(error?.stack??'').split('\\n').filter(line=>line.trimStart().startsWith('at ')).slice(0,4)}),{mode:0o600}));
        process.on('exit',code=>writeFileSync(cfg.control+'.exit',String(code),{mode:0o600}));
      }

      const instanceId=process.env.SPEC009_INSTANCE_ID,runId=process.env.SPEC009_RUN_ID;
      const deadline=performance.now()+5000;
      while(!existsSync(cfg.registration)&&performance.now()<deadline) await delay(10);
      if(!existsSync(cfg.registration)||readFileSync(cfg.registration,'utf8')!==instanceId||runId!==cfg.shared.SPEC009_RUN_ID) process.exit(2);
      Object.assign(process.env,cfg.shared,{SPEC009_INSTANCE_ID:instanceId,API_PORT:String(cfg.port)});
      const env=parseEnv(process.env);
      async function barrier(phase, meta) {
        const arm=cfg.control+'.arm';
        if(!existsSync(arm)) return;
        const plan=JSON.parse(readFileSync(arm,'utf8'));if(plan.phase!==phase)return;
        renameSync(arm,cfg.control+'.active');
        writeFileSync(cfg.control+'.arrived.tmp',JSON.stringify({phase,pid:process.pid,instanceId,...(meta||{})}));renameSync(cfg.control+'.arrived.tmp',cfg.control+'.arrived');
        const end=performance.now()+750;
        while(!existsSync(cfg.control+'.release')&&performance.now()<end)await delay(1);
        if(!existsSync(cfg.control+'.release'))throw Error('TEST_BARRIER_NOT_RELEASED');
        for(const suffix of ['.active','.release']){try{unlinkSync(cfg.control+suffix)}catch{}}
        return plan;
      }
      const cohorts={get:new Set(),origin:new Set(),report:new Set()};
      let observedGuard;
      const claimGuard=ReportAdmissionGuardService.prototype.acquire;
      ReportAdmissionGuardService.prototype.acquire=async function(...args){observedGuard=this;const entry=await claimGuard.apply(this,args);try{await cohort('report');return entry}catch(error){await this.finish(entry,Promise.resolve(),performance.now()+1000);throw error}};
      function cohort(phase){
        if(!cfg.observeCache||!existsSync(cfg.control+'.hold-'+phase))return Promise.resolve();
        if(cohorts[phase].size>=256)return Promise.reject(Error('TEST_COHORT_BOUND'));
        return new Promise((resolve,reject)=>{
          const entry={resolve:()=>{clearTimeout(entry.timer);cohorts[phase].delete(entry);resolve()},timer:undefined};
          entry.timer=setTimeout(()=>{cohorts[phase].delete(entry);reject(Error('TEST_COHORT_NOT_RELEASED'))},2500);
          cohorts[phase].add(entry);
        });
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
        if(args[0]==='GET'){await barrier('get',{hit:typeof result==='string'&&result.length>0,key:String(args[1]||'')});await cohort('get')}
        if(plan?.fault==='ack-lost')throw Error('TEST_ACK_LOST_AFTER_REAL_PUBLISH');
        return result;
      };

      let pressure={httpActive:0,httpWaiting:0,originActive:0,originQueued:0,originKeys:0,followers:0,publisher:0,publisherRejected:0};const failures=[];
      const peak=(key,value)=>pressure[key]=Math.max(pressure[key],value);
      const captureFailure=(stage,error)=>{
        if(!cfg.observeCache)return;const code=value=>typeof value==='string'&&/^[A-Z0-9_]{3,40}$/.test(value)?value:undefined;
        const entry={stage,code:code(error?.code)??({'Nested SQL checkout is forbidden.':'NESTED_SQL_CHECKOUT','Independent control cannot be awaited while retaining a SQL lease.':'CONTROL_WITH_SQL_HELD'}[error?.message]),sqlState:code(error?.meta?.code??error?.meta?.driverAdapterError?.cause?.originalCode??error?.cause?.code),type:['Error','RateLimiterRes','PrismaClientKnownRequestError','HttpError','DriverAdapterError','ResourceBusy'].includes(error?.constructor?.name)?error.constructor.name:undefined,frames:error instanceof Error?String(error.stack??'').split('\\n').filter(line=>line.trimStart().startsWith('at ')).slice(0,3):undefined};
        const previous=failures.find(row=>row.stage===entry.stage&&row.code===entry.code&&row.sqlState===entry.sqlState);
        if(previous)previous.count++;else if(failures.length<16)failures.push({...entry,count:1});
      };

      const recordOrigin=(origin)=>{if(!cfg.observeCache)return;const s=origin.snapshot();peak('originActive',s.active);peak('originQueued',s.queued);peak('originKeys',s.keys);peak('followers',s.followers)};
      let pausedPublisher;
      if(cfg.observeCache){
        const pump=CachePublisher.prototype.pump;
        CachePublisher.prototype.pump=function(){
          if(existsSync(cfg.control+'.hold-publisher')){
            if(!pausedPublisher){const owner=this;pausedPublisher={owner,pump,timer:setTimeout(()=>{captureFailure('test',{code:'TEST_PUBLISHER_HOLD_TIMEOUT'});pausedPublisher=undefined;pump.call(owner)},750)}}
            return;
          }
          return pump.call(this);
        };
        const enqueue=CachePublisher.prototype.enqueue;CachePublisher.prototype.enqueue=function(...args){const admitted=enqueue.apply(this,args);peak('publisher',this.snapshot().pending);if(!admitted)pressure.publisherRejected++;return admitted};
        const submit=CacheCoalescer.prototype.submit;CacheCoalescer.prototype.submit=function(...args){const result=submit.apply(this,args);recordOrigin(this);return result};
        const load=CacheCoalescer.prototype.load;CacheCoalescer.prototype.load=function(...args){const result=load.apply(this,args);recordOrigin(this);return result};
      }
      if(cfg.observeCache){const login=LoginService.prototype.login;LoginService.prototype.login=function(...args){return login.apply(this,args).catch(error=>{captureFailure('login',error);throw error})}}
      if(cfg.observeCache){const close=RedisRuntime.prototype.close;RedisRuntime.prototype.close=function(...args){const started=performance.now(),before=this.snapshot();return close.apply(this,args).then(()=>{
        writeFileSync(cfg.control+'.redis-close',JSON.stringify({pid:process.pid,instanceId,elapsedMs:performance.now()-started,before,after:this.snapshot()}),{mode:0o600});
      })}}
      let observedCache;
      if(cfg.observeCache){const read=CacheAside.prototype.read;CacheAside.prototype.read=function(...args){observedCache=this;return read.apply(this,args).catch(error=>{captureFailure('cache',error);throw error})}}
      let ordinal=0,closing=false;
      const db=createDatabaseContext(env.DATABASE_URL,{resources:{runId,instanceId,verifyClosed:async(identity)=>{
        // Keep exact backend proofs available while draining. Process-wide
        // guard repair still independently requires kernel proof of death.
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
            if(locked?.lastSqlDone)record(row,'held:driverGap',at-locked.lastSqlDone);
            let finished=false;const done=(failed)=>{if(finished)return;finished=true;const end=performance.now();record(row,kind,end-at,failed,true);if(locked&&kind!=='HRA_LOCK')record(row,'held:'+kind,end-at,failed);if(locked&&kind==='OTHER'){const detail=normalized==='SELECT CLOCK_TIMESTAMP() AS NOW'?'CLOCK':/account_hospital_links|hospital_records/i.test(text)?'PATIENT':/appointment_receipts/i.test(text)?'RECEIPT':/appointment_demo_eligibility/i.test(text)?'DEMO_OCCUPANCY':'DOMAIN_OTHER';record(row,'heldDetail:'+detail,end-at,failed)}if(locked)locked.lastSqlDone=end;
              if(kind==='HRA_LOCK'&&!failed)locked={at:end,row,lastSqlDone:end};
              if(kind==='COMMIT'||kind==='ROLLBACK'){if(began)record(began.row,'transaction',end-began.at,failed);if(locked)record(locked.row,'hraHeld',end-locked.at,failed);began=locked=undefined}};
            const last=args.length-1,callback=typeof args[last]==='function'?args[last]:undefined;
            if(callback)args[last]=(...reply)=>{done(Boolean(reply[0]));return callback(...reply)};
            try{const result=query(...args);if(!callback&&result?.then)return result.then(value=>{done(false);return value},error=>{done(true);throw error});return result}catch(error){done(true);throw error}
          };
        });
      }
      if(cfg.observeCache){const check=db.resources.assertIndependentEntry.bind(db.resources);db.resources.assertIndependentEntry=()=>{try{return check()}catch(error){captureFailure('control-order',{code:'CONTROL_WITH_SQL_HELD'});throw error}}}
      if(cfg.observeCache){const acquire=db.resources.acquireHttp.bind(db.resources);db.resources.acquireHttp=(...args)=>{const result=acquire(...args),s=db.resources.snapshot();peak('httpActive',s.http.active);peak('httpWaiting',s.http.waiting);return result}}
      const transaction=db.prisma.$transaction.bind(db.prisma);
      db.prisma.$transaction=(work,opts)=>{
        if(typeof work!=='function')return transaction(work,opts);
        return (async()=>{if(opts?.isolationLevel==='RepeatableRead'){await barrier('origin');await cohort('origin')}const committed=await transaction(async(tx)=>{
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
        return committed;})().catch(error=>{
          captureFailure('transaction',error);throw error;
        });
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
      let backgroundWork;
      const timer=setInterval(()=>{
        if(cfg.observeCache&&!backgroundWork&&existsSync(cfg.control+'.work-request')){
          const request=JSON.parse(readFileSync(cfg.control+'.work-request','utf8'));unlinkSync(cfg.control+'.work-request');
          let unscoped=0,maxBackground=0;const reserve=db.resources.reserve.bind(db.resources);
          db.resources.reserve=function(){if(this.current()?.kind!=='background')unscoped++;maxBackground=Math.max(maxBackground,this.snapshot().sql.background);return reserve()};
          backgroundWork=Promise.allSettled([ownedWorker.runCycle(),sweepAppointmentImpacts(db.prisma,new AuditRepository(db.prisma),undefined,new NotificationSourceRepository())]).then(results=>{
            writeFileSync(cfg.control+'.work-'+request.token+'.reply',JSON.stringify({pid:process.pid,instanceId,unscoped,maxBackground,results:results.map(r=>({status:r.status,code:r.status==='rejected'?(r.reason?.code??'BACKGROUND_FAILED'):undefined}))}),{mode:0o600});
          }).finally(()=>{db.resources.reserve=reserve;backgroundWork=undefined});
        }

        if(pausedPublisher&&!existsSync(cfg.control+'.hold-publisher')){const held=pausedPublisher;pausedPublisher=undefined;clearTimeout(held.timer);held.pump.call(held.owner)}
        for(const phase of ['get','origin','report'])if(cohorts[phase].size&&!existsSync(cfg.control+'.hold-'+phase))for(const entry of [...cohorts[phase]])entry.resolve();
        if(cfg.observeCache&&existsSync(cfg.control+'.inspect-request')){
          const request=JSON.parse(readFileSync(cfg.control+'.inspect-request','utf8'));unlinkSync(cfg.control+'.inspect-request');if(request.reset){for(const key of Object.keys(pressure))pressure[key]=0;failures.length=0}
          writeFileSync(cfg.control+'.inspect-'+request.token+'.tmp',JSON.stringify({token:request.token,pid:process.pid,instanceId,clock:performance.now(),cache:observedCache?{...observedCache.snapshotResources(),dataCommands:observedCache.redis.slots.slice(0,4).reduce((n,slot)=>n+slot.active.size,0)}:undefined,admission:db.resources.snapshot(),guards:observedGuard?.snapshot().map(({state,initiatorClean,workClean})=>({state,initiatorClean,workClean})),control:db.independent.snapshot(),pressure,failures,holds:{get:cohorts.get.size,origin:cohorts.origin.size}}),{mode:0o600});renameSync(cfg.control+'.inspect-'+request.token+'.tmp',cfg.control+'.inspect-'+request.token+'.reply');
        }
        if(cfg.traceContention&&existsSync(cfg.control+'.trace-start')){unlinkSync(cfg.control+'.trace-start');traces.clear();tracing=true;writeFileSync(cfg.control+'.trace-ready','READY')}
        if(cfg.traceContention&&existsSync(cfg.control+'.trace-stop')){unlinkSync(cfg.control+'.trace-stop');tracing=false;writeFileSync(cfg.control+'.trace.json',JSON.stringify([...traces.values()]),{mode:0o600})}
        if(!closing&&existsSync(cfg.stop)){closing=true;clearInterval(timer);void Promise.resolve(backgroundWork).then(()=>started.close()).then(()=>{writeFileSync(cfg.closed,'CLOSED');process.exit(0)}).catch(()=>process.exit(1));}},20);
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
  let guardWork: Promise<void> | undefined, guardTimer: ReturnType<typeof setInterval> | undefined;
  const physical = { peak: 0, samples: 0, errors: 0 };
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      if (guardTimer) clearInterval(guardTimer);
      await guardWork;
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
      await f.supervise('Get-Spec009UnclosedProcessCount -Manifest $m -Context $c'),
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
    const countBackends = async () =>
      (
        await f.client.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name LIKE 'spec009-pool:%' OR application_name LIKE 'spec009-notify:%'`,
        )
      ).rows[0].n as number;
    let backends = await countBackends();
    if (processes === 0 && listeners === 0 && backends > 0) {
      const deadline = performance.now() + 1000;
      while (backends > 0 && performance.now() < deadline) {
        await delay(20);
        backends = await countBackends();
      }
    }
    return { processes, listeners, backends };
  };
  try {
    acknowledgements = JSON.parse(
      await f.supervise('Start-Spec009TwoApis -Manifest $m -Context $c -PlanPath $p.path', {
        path: planPath,
      }),
    );
    // External I2 control belongs to the owned topology, never to Express or
    // another replica. The existing exclusive maintenance channel proves OS
    // incarnation death AND remote SQL absence before the original CAS.
    guardTimer = setInterval(() => {
      if (guardWork || closing) return;
      guardWork = (async () => {
        const query = {
          text: 'SELECT count(*)::int AS n, EXISTS(SELECT 1 FROM report_admission_guard WHERE token IS NOT NULL) AS busy FROM pg_stat_activity WHERE datname=current_database()',
          query_timeout: 750,
        };
        const sample = await f.client.query<{ n: number; busy: boolean }>(query);
        physical.peak = Math.max(physical.peak, sample.rows[0]!.n);
        physical.samples++;
        if (!sample.rows[0]!.busy) return;
        await f.supervise(
          `. (Join-Path $env:SPEC009_REPO 'scripts/performance/spec009-guard-supervisor.ps1')
          foreach($instance in $p.instances) {
            $null=Repair-Spec009GuardOwner -Manifest $m -Context $c -InstanceId $instance -MaintenanceRole 'spec009_migrator'
          }`,
          { instances: acknowledgements.map((api) => api.instanceId) },
        );
      })()
        .catch(() => {
          physical.errors++; /* Unknown means retain, never release. */
        })
        .finally(() => {
          guardWork = undefined;
        });
    }, 250).unref();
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
    physicalSnapshot: () => ({ ...physical }),
    kill: async (index: number) => {
      assert.ok(index === 0 || index === 1, 'Exact API slot');
      const owner = acknowledgements[index]!;
      await f.supervise(
        `$receipt=@(Get-Spec009Events -Manifest $m -Context $c | Where-Object { $_.type -eq 'PROCESS_CREATED' -and $_.data.incarnation -ceq $p.instanceId })
        Assert-Spec009Condition ($receipt.Count -eq 1) 'EXACT_PROCESS_RECEIPT_REQUIRED'
        $identity=$receipt[0].data
        Assert-Spec009Condition ($identity.pid -eq $p.pid) 'EXACT_API_PID'
        if(-not (Test-Spec009ProcessClosed -Identity $identity)) {
          $child=Get-Process -Id $identity.pid -ErrorAction Stop
          Assert-Spec009ProcessIdentity -Child $child -Identity $identity
          $child.Kill(); $null=$child.WaitForExit(5000)
        }
        Assert-Spec009Condition (Test-Spec009ProcessClosed -Identity $identity) 'PROCESS_CLOSE_UNPROVEN'`,
        { instanceId: owner.instanceId, pid: owner.pid },
      );
    },
    arm: (
      phase:
        | 'get'
        | 'publish'
        | 'snapshot'
        | 'page'
        | 'origin'
        | 'notification-commit'
        | 'notification-before-commit',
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
        wait: async (pendingRequest?: Promise<{ status: number; body?: unknown }>) => {
          let settled: { status: number } | undefined;
          let rejected: unknown;
          if (pendingRequest) {
            void pendingRequest.then(
              (reply) => {
                settled = { status: reply.status };
              },
              (err) => {
                rejected = err;
              },
            );
          }
          const end = performance.now() + 3000;
          while (!existsSync(control + '.arrived') && performance.now() < end) {
            if (settled) {
              throw new Error(
                `CACHE_${phase.toUpperCase()}_BARRIER_ABSENT_REQUEST_SETTLED: status=${settled.status}`,
              );
            }
            if (rejected) {
              throw new Error(
                `CACHE_${phase.toUpperCase()}_BARRIER_ABSENT_REQUEST_REJECTED: ${
                  rejected instanceof Error ? rejected.message : String(rejected)
                }`,
              );
            }
            await delay(5);
          }
          if (!existsSync(control + '.arrived'))
            throw new Error('CACHE_' + phase.toUpperCase() + '_BARRIER_ABSENT');
          return JSON.parse(readFileSync(control + '.arrived', 'utf8')) as {
            phase: string;
            pid: number;
            instanceId: string;
            hit?: boolean;
            key?: string;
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
    holdCachePhase: (phase: 'get' | 'origin' | 'publisher' | 'report', index: number) => {
      if (!options.observeCache || (index !== 0 && index !== 1))
        throw new Error('Owned bounded cohort required');
      const file = path.join(controlDirectory, index + '.hold-' + phase);
      assert.ok(!existsSync(file), 'One cohort per phase/API');
      writeFileSync(file, 'HOLD', { mode: 0o600 });
      return () => {
        if (existsSync(file)) unlinkSync(file);
      };
    },
    redisClosure: (index: number) => {
      if (!options.observeCache || (index !== 0 && index !== 1))
        throw new Error('Owned Redis closure required');
      const row = JSON.parse(
        readFileSync(path.join(controlDirectory, index + '.redis-close'), 'utf8'),
      ) as {
        pid: number;
        instanceId: string;
        elapsedMs: number;
        before: { pending: number };
        after: { pending: number; ready: number; connecting: number };
      };
      assert.equal(row.pid, acknowledgements[index]!.pid);
      assert.equal(row.instanceId, acknowledgements[index]!.instanceId);
      return row;
    },
    runWorkers: async (index: number) => {
      assert.ok(options.observeCache && (index === 0 || index === 1));
      const control = path.join(controlDirectory, String(index)),
        token = randomUUID();
      write(control + '.work-request.tmp', { token });
      renameSync(control + '.work-request.tmp', control + '.work-request');
      const end = performance.now() + 5000;
      while (!existsSync(control + '.work-' + token + '.reply') && performance.now() < end)
        await delay(5);
      const result = JSON.parse(readFileSync(control + '.work-' + token + '.reply', 'utf8')) as {
        pid: number;
        instanceId: string;
        unscoped: number;
        maxBackground: number;
        results: { status: string; code?: string }[];
      };
      assert.equal(result.pid, acknowledgements[index]!.pid);
      assert.equal(result.instanceId, acknowledgements[index]!.instanceId);
      return result;
    },
    inspectCache: async (index: number, reset = false) => {
      if (!options.observeCache || (index !== 0 && index !== 1))
        throw new Error('Owned cache observer required');
      const control = path.join(controlDirectory, String(index)),
        token = randomUUID();
      write(control + '.inspect-request.tmp', { token, reset });
      renameSync(control + '.inspect-request.tmp', control + '.inspect-request');
      const end = performance.now() + 1500;
      do {
        if (existsSync(control + '.inspect-' + token + '.reply')) {
          const reply = JSON.parse(
            readFileSync(control + '.inspect-' + token + '.reply', 'utf8'),
          ) as {
            token: string;
            guards?: { state: string; initiatorClean: boolean; workClean: boolean }[];
            control?: { active: number; pending: number; suspended: boolean };
            pressure: Record<string, number>;
            failures: { stage: string; code?: string; sqlState?: string; count: number }[];
            holds: { get: number; origin: number };
            pid: number;
            instanceId: string;
            clock: number;
            cache?: {
              dataCommands: number;
              health?: { state: string; successes: number };
              origin: { active: number; queued: number; followers: number; keys: number };
              publication: { pending: number };
              redis: {
                ready: number;
                pending: number;
                inFlight: number;
                queued: number;
                dataPending: number;
                probePending: number;
              };
            };
            admission: {
              http: { active: number; waiting: number };
              sql: Record<string, number>;
              pendingCleanup: number;
            };
          };
          if (reply.token === token) {
            assert.equal(reply.instanceId, acknowledgements[index]!.instanceId);
            assert.equal(reply.pid, acknowledgements[index]!.pid);
            return reply;
          }
        }
        await delay(5);
      } while (performance.now() < end);
      const fatal = existsSync(control + '.fatal')
        ? readFileSync(control + '.fatal', 'utf8')
        : undefined;
      const exit = existsSync(control + '.exit')
        ? readFileSync(control + '.exit', 'utf8')
        : undefined;
      throw new Error(
        'Owned cache observation not acknowledged; ' + JSON.stringify({ fatal, exit }),
      );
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
    `CREATE TABLE spec009_test_clock(observed_at timestamptz NOT NULL);
     INSERT INTO spec009_test_clock
     SELECT GREATEST(
       clock_timestamp(),
       COALESCE((SELECT max(effective_from) + interval '1 second' FROM scheduling_policy_revisions), clock_timestamp())
     )`,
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
