import type { FastifyInstance } from 'fastify';
import { registerCoverRoutes } from './covers';

/** The door module: check-in, attendees, CSV import and export, and cover images. */
export function register(app: FastifyInstance): void {
  registerCoverRoutes(app);
}
