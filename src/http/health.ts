import type { FastifyInstance } from 'fastify';
import { ok, publicRoute } from './route';

/** GET /api/health. The server listens only after migrations ran, so reaching this route means ready. */
export function registerHealth(app: FastifyInstance): void {
  publicRoute(app, {
    method: 'GET',
    path: '/api/health',
    handler: async () => ok({ status: 'ok' }),
  });
}
