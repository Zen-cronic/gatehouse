import type { FastifyInstance } from 'fastify';
import { registerAttendeeRoutes } from './attendees';
import { registerCheckInRoutes } from './check-in';
import { registerCoverRoutes } from './covers';
import { registerImportRoutes } from './import';

/** The door module: check-in, attendees, CSV import and export, and cover images. */
export function register(app: FastifyInstance): void {
  registerCheckInRoutes(app);
  registerAttendeeRoutes(app);
  registerImportRoutes(app);
  registerCoverRoutes(app);
}
