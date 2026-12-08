import { randomInt, randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { EventEmitter, once } from 'node:events';
import { createClient } from '@redis/client';
import { expect, it } from 'vitest';

const runtimePath = '../../src/shared/cache/' + 'redis-runtime.js';
type Target = { url: string; runId: string; owner: string };
type SocketRecord = { socket: Socket; closed: boolean; commands: string[][] };

// A real TCP/RESP peer owned by this test, not a Redis authority or an inherited
// endpoint. It never reads dotenv, accepts external URLs, or opens PostgreSQL.
async function controlledRedis(
  work: (peer: {
    target: Target;
    records: SocketRecord[];
    events: EventEmitter;
    blackhole: () => void;
    waitClosed: (records: SocketRecord[]) => Promise<void>;
  }) => Promise<void>,
  handshakeBlackhole = false,
) {
  if (process.env.NODE_ENV !== 'test' || !/^24\./.test(process.versions.node))
    throw new Error('Explicit TEST Node24 required before sockets');
  const runId = randomUUID(),
    owner = 'spec009-controlled-redis';
  const records: SocketRecord[] = [],
    events = new EventEmitter();
  let blackhole = handshakeBlackhole;
  const server = createServer((socket) => {
    const record = { socket, closed: false, commands: [] as string[][] };
    records.push(record);
    socket.on('error', () => {});
    socket.once('close', () => {
      record.closed = true;
      events.emit('change');
    });
    let buffer = Buffer.alloc(0);
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data]);
      for (;;) {
        const end = buffer.indexOf('\r\n');
        if (end < 0) return;
        if (buffer[0] !== 42) {
          socket.destroy();
          return;
        }
        const count = Number(buffer.subarray(1, end).toString());
        let offset = end + 2;
        const args: string[] = [];
        for (let i = 0; i < count; i++) {
          const line = buffer.indexOf('\r\n', offset);
          if (line < 0) return;
          if (buffer[offset] !== 36) {
            socket.destroy();
            return;
          }
          const length = Number(buffer.subarray(offset + 1, line).toString());
          if (buffer.length < line + 2 + length + 2) return;
          args.push(buffer.subarray(line + 2, line + 2 + length).toString());
          offset = line + 2 + length + 2;
        }
        buffer = buffer.subarray(offset);
        record.commands.push(args);
        events.emit('change');
        if (blackhole) continue;
        if (args[0] === 'HELLO') socket.write('%1\r\n+proto\r\n:3\r\n');
        else if (args[0] === 'CLIENT') socket.write('+OK\r\n');
        else if (args[0] === 'PING') socket.write('+PONG\r\n');
        else socket.write('$2\r\nOK\r\n');
      }
    });
  });
  let port: number | undefined;
  try {
    for (let i = 0; i < 32; i++) {
      const candidate = randomInt(49152, 65535);
      try {
        await new Promise<void>((resolve, reject) => {
          const failed = (error: Error) => {
            server.removeListener('listening', listening);
            reject(error);
          };
          const listening = () => {
            server.removeListener('error', failed);
            resolve();
          };
          server.once('error', failed);
          server.once('listening', listening);
          server.listen(candidate, '127.0.0.1');
        });
        port = candidate;
        break;
      } catch {
        /* Bind rejection creates no foreign-resource connection. */
      }
    }
    if (port === undefined) throw new Error('No exclusive controlled TEST port');
    const target = { url: `redis://127.0.0.1:${port}/0`, runId, owner };
    const waitClosed = async (list: SocketRecord[]) => {
      const signal = AbortSignal.timeout(1000);
      while (list.some((record) => !record.closed)) await once(events, 'change', { signal });
    };
    await work({
      target,
      records,
      events,
      blackhole: () => {
        blackhole = true;
      },
      waitClosed,
    });
  } finally {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    for (const { socket } of records) socket.destroy();
    await closed;
    expect(records.every((record) => record.socket.destroyed)).toBe(true);
  }
}

it('demonstrates that abandoning a Promise.race leaves a real official-client command and socket alive', async () => {
  await controlledRedis(async (peer) => {
    const client = createClient({
      url: peer.target.url,
      socket: { connectTimeout: 250, reconnectStrategy: false },
      disableOfflineQueue: true,
    });
    client.on('error', () => {});
    await client.connect();
    peer.blackhole();
    let settled = false;
    const pending = client.sendCommand(['GET', 'synthetic-probe']).then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    try {
      const abandoned = await Promise.race([
        pending.then(() => false),
        new Promise<true>((resolve) => setTimeout(() => resolve(true), 30)),
      ]);
      expect(abandoned).toBe(true);
      expect(settled).toBe(false);
      expect(client.isOpen).toBe(true);
    } finally {
      client.destroy();
      await pending;
      await peer.waitClosed(peer.records);
    }
  });
}, 10000);

it('bounds 64 in-flight plus 64 waiting, destroys timed-out sockets and settles every companion within one second', async () => {
  await controlledRedis(async (peer) => {
    const { RedisRuntime } = await import(runtimePath);
    const runtime = new RedisRuntime({ ...peer.target, random: () => 1 });
    try {
      await runtime.start();
      expect(runtime.snapshot().ready).toBe(5);
      expect(await runtime.command(['PING'])).toBe('PONG');
      peer.blackhole();
      const started = performance.now();
      const work = Array.from({ length: 140 }, () =>
        runtime.command(['GET', 'synthetic-probe']).then(
          () => ({ ok: true, elapsed: performance.now() - started }),
          () => ({ ok: false, elapsed: performance.now() - started }),
        ),
      );
      expect(runtime.snapshot().inFlight).toBe(64);
      expect(runtime.snapshot().queued).toBe(64);
      const results = await Promise.all(work);
      expect(results.every((result) => !result.ok)).toBe(true);
      expect(Math.max(...results.map((result) => result.elapsed))).toBeLessThan(1000);
      expect(runtime.snapshot().inFlight).toBe(0);
      expect(runtime.snapshot().queued).toBe(0);
      const used = peer.records.filter((record) =>
        record.commands.some((args) => args[0] === 'GET'),
      );
      expect(used).toHaveLength(4);
      expect(
        used.map((record) => record.commands.filter((args) => args[0] === 'GET').length),
      ).toEqual([16, 16, 16, 16]);
      await peer.waitClosed(used);
      // No retry of any request is emitted on a replacement connection.
      expect(
        peer.records.flatMap((record) => record.commands).filter((args) => args[0] === 'GET'),
      ).toHaveLength(64);
    } finally {
      await runtime.close();
    }
  });
}, 10000);

it('includes queue wait in an absolute deadline and closes siblings rather than merely rejecting the queued promise', async () => {
  await controlledRedis(async (peer) => {
    const { RedisRuntime } = await import(runtimePath);
    const runtime = new RedisRuntime({ ...peer.target, random: () => 1 });
    try {
      await runtime.start();
      peer.blackhole();
      const companions = Array.from({ length: 64 }, () =>
        runtime.command(['GET', 'synthetic-held']).catch(() => null),
      );
      const started = performance.now();
      await expect(runtime.command(['GET', 'synthetic-queued'], 100)).rejects.toThrow();
      expect(performance.now() - started).toBeLessThan(300);
      expect(
        peer.records
          .flatMap((record) => record.commands)
          .some((args) => args[1] === 'synthetic-queued'),
      ).toBe(false);
      const closing = runtime.close();
      await Promise.all(companions);
      await closing;
      expect(runtime.snapshot().pending).toBe(0);
      await peer.waitClosed(peer.records);
    } finally {
      await runtime.close();
    }
  });
}, 10000);

it('bounds a blackholed handshake to 250ms and rejects offline commands without queuing or request reconnection', async () => {
  await controlledRedis(async (peer) => {
    const { RedisRuntime } = await import(runtimePath);
    const runtime = new RedisRuntime({ ...peer.target, random: () => 1 });
    try {
      const started = performance.now();
      await runtime.start();
      expect(performance.now() - started).toBeLessThan(500);
      expect(runtime.snapshot().ready).toBe(0);
      await expect(runtime.command(['GET', 'synthetic-offline'])).rejects.toThrow();
      expect(runtime.snapshot().pending).toBe(0);
      await runtime.close();
      await peer.waitClosed(peer.records);
      expect(
        peer.records.flatMap((record) => record.commands).some((args) => args[0] === 'GET'),
      ).toBe(false);
    } finally {
      await runtime.close();
    }
  }, true);
}, 10000);

it('reconnects outside requests with one attempt per slot and closes during an unfinished handshake', async () => {
  await controlledRedis(async (peer) => {
    const { RedisRuntime } = await import(runtimePath);
    let failures = 0;
    const runtime = new RedisRuntime({
      ...peer.target,
      random: () => 0,
      onFailure: () => {
        failures++;
      },
    });
    try {
      await runtime.start();
      const failedAt = performance.now();
      peer.records[0]!.socket.destroy();
      const signal = AbortSignal.timeout(1500);
      while (peer.records.length < 6) await once(peer.events, 'change', { signal });
      expect(performance.now() - failedAt).toBeGreaterThanOrEqual(240);
      expect(failures).toBe(1);
      // Reconnect happens even though no request was sent after the failure.
      expect(peer.records.filter((record) => !record.closed).length).toBeLessThanOrEqual(5);
      await runtime.close();
      await peer.waitClosed(peer.records);
      expect(runtime.snapshot().pending).toBe(0);
      await expect(runtime.command(['PING'])).rejects.toThrow(/CLOSED/);
    } finally {
      await runtime.close();
    }
  });
  await controlledRedis(async (peer) => {
    const { RedisRuntime } = await import(runtimePath);
    const runtime = new RedisRuntime({ ...peer.target, random: () => 0 });
    const starting = runtime.start();
    const signal = AbortSignal.timeout(1000);
    while (!peer.records.some((record) => record.commands.length > 0))
      await once(peer.events, 'change', { signal });
    const started = performance.now();
    const closing = runtime.close();
    expect(runtime.close()).toBe(closing);
    await closing;
    await starting;
    expect(performance.now() - started).toBeLessThan(500);
    await peer.waitClosed(peer.records);
    expect(runtime.snapshot().ready).toBe(0);
  }, true);
}, 10000);
