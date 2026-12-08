import { createHash } from 'node:crypto';
import type { Request, RequestHandler, Response, Router } from 'express';

const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
type HttpMethod = (typeof methods)[number];

export interface Operation {
  readonly operation: string;
  readonly method: HttpMethod | 'OTHER';
}

const unmatched: Operation = { operation: 'UNMATCHED', method: 'OTHER' };
const preRouting: Operation = { operation: 'PRE_ROUTING', method: 'OTHER' };

interface RouteRegistration {
  path: unknown;
  methods: Record<string, boolean>;
}
interface RouterLayer {
  route?: RouteRegistration;
  handle: { stack?: RouterLayer[] } & RequestHandler;
  slash: boolean;
}

export const MAX_OPERATIONS = 128;

export function createOperationRegistry(mounts: ReadonlyArray<{ router: Router; prefix: string }>) {
  const operations: Operation[] = [unmatched, preRouting];
  const registration = new WeakMap<object, Map<string, Operation>>();
  const fallbacks = new WeakMap<Response, Operation>();
  const keys = new Set<string>();
  const early: { pattern: RegExp; byMethod: Map<string, Operation> }[] = [];

  function register(stack: RouterLayer[], prefix: string, explicitMounts: Set<Router>) {
    for (const layer of stack) {
      if (!layer.route) {
        if (layer.handle.stack && !explicitMounts.has(layer.handle as unknown as Router)) {
          if (!layer.slash)
            throw new Error('Declare the mounted router prefix in the operation registry.');
          register(layer.handle.stack, prefix, explicitMounts);
        }
        continue;
      }
      const route = layer.route;
      const byMethod = new Map<string, Operation>();
      if (route.methods._all) {
        byMethod.set('*', preRouting);
      } else {
        if (typeof route.path !== 'string' || !/^\/(?:[a-zA-Z0-9_:-]+\/?)*$/.test(route.path))
          throw new Error('Cannot assign an operation to the route pattern.');
        const base =
          (prefix + route.path)
            .replace(/\/$/, '')
            .slice(1)
            .replaceAll('/', '.')
            .replaceAll(':', 'PARAM-')
            .toUpperCase() || 'ROOT';
        const operation =
          base.length <= 80
            ? base
            : base.slice(0, 62) +
              '.' +
              createHash('sha256').update(base).digest('hex').slice(0, 16).toUpperCase();
        if (!/^[A-Z][A-Z0-9_.-]{1,79}$/.test(operation))
          throw new Error('Invalid operation identifier.');
        for (const rawMethod of Object.keys(route.methods)) {
          const method = methods.find((item) => item.toLowerCase() === rawMethod);
          if (!method) throw new Error('Unsupported registered HTTP method.');
          const key = method + ' ' + operation;
          if (keys.has(key)) throw new Error('Duplicate operation ' + key);
          keys.add(key);
          const descriptor = { operation, method };
          operations.push(descriptor);
          byMethod.set(method, descriptor);
        }
        const get = byMethod.get('GET');
        if (get && !byMethod.has('HEAD')) byMethod.set('HEAD', get);
      }
      for (const routePath of Array.isArray(route.path) ? route.path : [route.path]) {
        if (typeof routePath !== 'string') continue;
        const fullPath = (prefix + routePath).replace(/\/$/, '');
        const pattern = new RegExp(
          '^' +
            fullPath
              .split('/')
              .map((part) =>
                part.startsWith(':') ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
              )
              .join('/') +
            '/?$',
          'i',
        );
        early.push({ pattern, byMethod });
      }
      registration.set(route, byMethod);
    }
  }

  const explicitMounts = new Set(mounts.map(({ router }) => router));
  for (const { router, prefix } of mounts)
    register(router.stack as unknown as RouterLayer[], prefix, explicitMounts);
  if (operations.length > MAX_OPERATIONS)
    throw new Error('The operation registry supports at most 128 series.');
  return {
    operations: Object.freeze(operations),
    resolve(req: Request, res: Response) {
      const route = req.route as object | undefined;
      const registered = route ? registration.get(route) : undefined;
      return (
        fallbacks.get(res) ?? registered?.get(req.method) ?? registered?.get('*') ?? preRouting
      );
    },
    markAdmissionRejected(req: Request, res: Response) {
      const path = req.originalUrl.split('?')[0]!;
      const match = early.find(
        (entry) =>
          entry.pattern.test(path) && (entry.byMethod.has(req.method) || entry.byMethod.has('*')),
      );
      fallbacks.set(res, match?.byMethod.get(req.method) ?? match?.byMethod.get('*') ?? unmatched);
    },
    markUnmatched(res: Response) {
      fallbacks.set(res, unmatched);
    },
  };
}
