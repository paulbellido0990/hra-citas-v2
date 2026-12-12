import { AsyncLocalStorage } from 'node:async_hooks';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';

type Scope = { deadline: number; client?: PrismaClient; tx?: Prisma.TransactionClient };
const scope = new AsyncLocalStorage<Scope>();
export class ChatbotDeadlineExceeded extends Error {}

export function withChatbotDeadline<T>(deadline: number, work: () => Promise<T>) {
  return scope.run({ deadline }, work);
}

export function chatbotDb(prisma: PrismaClient): PrismaClient | Prisma.TransactionClient {
  const current = scope.getStore();
  return current?.client === prisma && current.tx ? current.tx : prisma;
}

function remaining() {
  const ms = Math.floor((scope.getStore()?.deadline ?? Infinity) - performance.now());
  if (ms <= 0) throw new ChatbotDeadlineExceeded('CHATBOT_DEADLINE_EXCEEDED');
  return ms;
}

export async function chatbotTransaction<T>(
  prisma: PrismaClient,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const current = scope.getStore();
  if (!current) return prisma.$transaction(work);
  if (current.tx) {
    if (current.client !== prisma) throw new Error('CHATBOT_TRANSACTION_CLIENT_MISMATCH');
    remaining();
    return work(current.tx);
  }
  const budget = remaining();
  return prisma.$transaction(
    async (raw) => {
      // Only a transaction-local facade: no alternate Prisma pool, nested transaction,
      // domain write gate or authorization cache. Recompute before every SQL operation.
      const execute = async (target: object, key: PropertyKey, args: unknown[]) => {
        const ms = String(remaining());
        await raw.$executeRawUnsafe(
          "SELECT set_config('statement_timeout',$1,true),set_config('lock_timeout',$1,true)",
          ms,
        );
        const method = Reflect.get(target, key) as (...values: unknown[]) => Promise<unknown>;
        let result: unknown;
        try {
          result = await method.apply(target, args);
        } catch (error) {
          if (
            error instanceof Error &&
            /statement timeout|lock timeout|transaction.*expired/i.test(error.message)
          )
            throw new ChatbotDeadlineExceeded('CHATBOT_SQL_DEADLINE_EXCEEDED');
          throw error;
        }
        remaining();
        return result;
      };
      const delegates = new Map<PropertyKey, object>();
      const tx = new Proxy(raw, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key);
          if (
            typeof key === 'string' &&
            ['$executeRaw', '$queryRaw', '$executeRawUnsafe', '$queryRawUnsafe'].includes(key)
          )
            return (...args: unknown[]) => execute(target, key, args);
          if (
            value &&
            typeof value === 'object' &&
            typeof key === 'string' &&
            !key.startsWith('$')
          ) {
            if (!delegates.has(key))
              delegates.set(
                key,
                new Proxy(value, {
                  get(delegate, method) {
                    const fn: unknown = Reflect.get(delegate, method);
                    return typeof fn === 'function'
                      ? (...args: unknown[]) => execute(delegate, method, args)
                      : fn;
                  },
                }),
              );
            return delegates.get(key);
          }
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      return scope.run({ ...current, client: prisma, tx }, async () => {
        const result = await work(tx);
        remaining();
        return result;
      });
    },
    { maxWait: Math.min(1000, budget), timeout: budget },
  );
}
