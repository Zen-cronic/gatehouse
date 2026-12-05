import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Readable } from 'node:stream';
import { db } from '../db/pool';
import { loadMemberAccess } from '../shared/access';
import type { Access } from '../shared/access';
import { isUuid } from '../shared/ids';
import type { OrgRow, Role } from '../shared/rows';
import { authenticate } from './auth';
import type { AuthUser } from './auth';
import { clientGoneSignal } from './client-signal';
import { forbidden, notFound, payloadTooLarge, validationError } from './errors';
import { safeHeaderValue, safeHeaders } from './headers';
import { MultipartError, readUploadedFile } from './multipart';
import type { UploadedFile } from './multipart';
import { buildPage, parsePageRequest } from './pagination';
import type { Page, PageRequest } from './pagination';
import type { Schema } from './validate';

// The request pipeline. Every route is declared with publicRoute, userRoute
// or orgRoute, and every request then passes the same stages in the same
// order, which is the order the spec asks for when several problems apply
// (D1):
//
//   1. 401  the bearer token                       (userRoute, orgRoute)
//   2. 404  path ids are well formed; the org exists and the caller is a
//           member (orgRoute); then `load` fetches every other resource the
//           path names and throws notFound()
//   3. 403  the member's role is in `roles` (orgRoute); then `authorize`
//   4. 400  the body (JSON or upload), the Idempotency-Key header, the
//           query string, `limit` and `cursor`
//   5. the handler: lookups of things the body names, 409 state checks,
//           and a 402 last of all
//
// Stages 1 to 3 run before the request body is read. The handler gets its
// validated input only after they pass, so a route cannot answer a 400 or a
// 409 to a caller who should have had a 401, 404 or 403. The one exception
// is `authorizeWithBody` (adding a team member): that part of stage 3 needs
// a body field, so it runs once the body is in and before it is validated.
//
// The caller decides when a body arrives, and that can be long after the
// headers. So when a request carries a body, stages 1 to 3 run a second time
// once the whole body is in and before any of it is decoded: a token that
// was logged out, a membership that was removed or a role that was lowered
// in the meantime gets the same 401, 404 or 403, and the handler works with
// what is true now, not with what was true when the headers arrived.

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** What a handler returns. Build it with ok, created, noContent or raw. */
export interface Reply {
  status: number;
  body?: unknown;
  raw?: { contentType: string; data: Buffer | string | Readable };
  headers?: Record<string, string>;
}

/** 200 with a JSON body. */
export function ok(body: unknown): Reply {
  return { status: 200, body };
}

/** 201 with a JSON body. */
export function created(body: unknown): Reply {
  return { status: 201, body };
}

/** 204 with no body. */
export function noContent(): Reply {
  return { status: 204 };
}

/** A non-JSON body (CSV, image bytes). A Readable is streamed to the client. */
export function raw(status: number, contentType: string, data: Buffer | string | Readable, headers?: Record<string, string>): Reply {
  return { status, raw: { contentType, data }, headers };
}

/** A stored response replayed as it was first sent (idempotency). */
export function replay(status: number, body: unknown): Reply {
  return { status, body };
}

/** Available in `load` and `authorize`: who is calling and which ids the path names. */
export interface GateContext<TUser> {
  /** Path parameters. Each one is a well-formed id, lower-cased. */
  params: Record<string, string>;
  user: TUser;
  /**
   * The Idempotency-Key header as it was sent, or null. Only on routes that
   * declare `idempotencyKey: true`, and not validated yet (stage 4 does
   * that). For a `load` that must know whether the request repeats an
   * earlier one before it decides on a 404.
   */
  sentIdempotencyKey: string | null;
}

export interface OrgGateContext extends GateContext<AuthUser> {
  /** The org named by `:orgId`. The caller is a member of it. */
  org: OrgRow;
  /** The caller's role in that org. */
  role: Role;
  /**
   * What the caller's teams let them see and lead (src/shared/access.ts).
   * Use it in `load` (an event the caller cannot see is a 404) and in
   * `authorize` (seen but not allowed is a 403).
   */
  access: Access;
}

/** Added for the handler, once stages 1 to 4 have passed. */
export interface Input<TRes, TBody, TQuery> {
  /** Whatever `load` returned. */
  res: TRes;
  /** The validated JSON body. Only on routes that declare `body`. */
  body: TBody;
  /** The validated query string. Only on routes that declare `query`. */
  query: TQuery;
  /** Only on routes that declare `paginated: true`. */
  page: PageRequest;
  /** Builds `{items, next_cursor}` from rows read with `LIMIT page.limit + 1`. */
  paginate<R extends { seq: number }, T>(rows: R[], serialize: (row: R) => T): Page<T>;
  /** Only on routes that declare `idempotencyKey: true`. */
  idempotencyKey: string;
  /** Only on routes that declare `upload`. */
  file: UploadedFile;
  /** Aborted when the client's connection closes before the response is complete. */
  signal: AbortSignal;
}

interface CommonSpec<TGate, TRes, TBody, TQuery> {
  method: HttpMethod;
  /** Fastify path under /api, for example '/api/orgs/:orgId/events/:eventId'. Every parameter is an id. */
  path: string;
  /**
   * Stage 2. Fetch every resource the path names, scoped to the org or the
   * caller, and throw notFound() for one that is missing or not visible.
   */
  load?: (ctx: TGate) => Promise<TRes>;
  /** Stage 3. Throw forbidden() when the caller can see the resource but may not do this. */
  authorize?: (ctx: TGate & { res: TRes }) => void | Promise<void>;
  /**
   * Stage 3, for a route whose 404 depends on a field of the body (A1, D1a:
   * adding a team member). It runs once the body has arrived and before the
   * body is validated, so it can answer 404 or 403 ahead of any 400.
   * `peek(field)` gives one top-level field of the JSON body as sent, or
   * undefined when there is no such field or the body is not a JSON object;
   * the value is unchecked. Use `authorize` wherever the body is not needed.
   */
  authorizeWithBody?: (ctx: TGate & { res: TRes; peek(field: string): unknown }) => void | Promise<void>;
  /** Stage 4. The route takes a JSON object body with this schema. */
  body?: Schema<TBody>;
  /**
   * Stage 4. Named query parameters; build it with v.query so unknown ones are
   * ignored. On a list, these are its filters: a cursor is only valid with
   * the same values.
   */
  query?: Schema<TQuery>;
  /** Stage 4. The route is a list: reads `limit` and `cursor`. */
  paginated?: boolean;
  /** Stage 4. Requires an Idempotency-Key header of 1 to 255 printable ASCII characters. */
  idempotencyKey?: boolean;
  /** Stage 4. The route takes multipart/form-data with one file part. */
  upload?: { field: string; maxFileBytes: number };
  /**
   * Stage 4. The route takes no body: nothing, whitespace, `{}` or JSON
   * `null` passes, and anything else (malformed JSON, a field, any other
   * value that is not an object) is 400 `validation_error` (D2, D6, V15).
   * Without this a body is ignored (F5).
   */
  emptyBody?: boolean;
  /** Stage 5. */
  handler: (ctx: TGate & Input<TRes, TBody, TQuery>) => Promise<Reply>;
}

export type PublicRouteSpec<TRes, TBody, TQuery> = CommonSpec<GateContext<null>, TRes, TBody, TQuery>;
export type UserRouteSpec<TRes, TBody, TQuery> = CommonSpec<GateContext<AuthUser>, TRes, TBody, TQuery>;
export interface OrgRouteSpec<TRes, TBody, TQuery> extends CommonSpec<OrgGateContext, TRes, TBody, TQuery> {
  /** Roles allowed to call the route. A member with another role gets 403. */
  roles: readonly Role[];
}

/** Both roles: any member of the org. */
export const ANY_MEMBER: readonly Role[] = ['owner', 'staff'];
/** Owners only. */
export const OWNER_ONLY: readonly Role[] = ['owner'];

const JSON_BODY_LIMIT = 1_048_576;
/** Room for the multipart boundary lines and part headers around an uploaded file. */
const MULTIPART_OVERHEAD = 65_536;
const IDEMPOTENCY_KEY_PATTERN = /^[\x20-\x7e]{1,255}$/;
const JSON_CONTENT_TYPE = /^application\/json\s*(;.*)?$/i;

type Kind = 'public' | 'user' | 'org';

interface Gate {
  params: Record<string, string>;
  sentIdempotencyKey: string | null;
  user: AuthUser | null;
  org?: OrgRow;
  role?: Role;
  access?: Access;
  res: unknown;
}

const gates = new WeakMap<FastifyRequest, Gate>();

function readParams(req: FastifyRequest): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [name, value] of Object.entries((req.params ?? {}) as Record<string, unknown>)) {
    // An id that is not well formed names nothing: 404, the same as an unknown id.
    if (!isUuid(value)) throw notFound();
    params[name] = value.toLowerCase();
  }
  return params;
}

/**
 * True when the server had to wait for body bytes that the caller sends when
 * it chooses. Fastify reads no body on GET and HEAD, and none when the
 * headers announce none.
 */
function waitedForBody(req: FastifyRequest): boolean {
  if (req.method === 'GET' || req.method === 'HEAD') return false;
  const length = req.headers['content-length'];
  return req.headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0');
}

const PLAIN_INTEGER = /^-?(?:0|[1-9][0-9]*)$/;
const NUMBER_PARTS = /^-?([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/;

/** True when a JSON number literal is exactly a whole number, such as `25`, `25.0` or `2.5e1`. */
function isWholeNumberLiteral(source: string): boolean {
  if (PLAIN_INTEGER.test(source)) return true;
  const parts = NUMBER_PARTS.exec(source);
  if (!parts) return false;
  const [, whole = '', fraction = '', exponent = '0'] = parts;
  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  // Every digit after the decimal point, once the exponent is applied, must be zero.
  return /^0*$/.test(point <= 0 ? digits : digits.slice(point));
}

/**
 * JSON.parse rounds a literal such as 100000000.000000001 to a whole number,
 * which would then pass an integer check. Such a number is read as NaN, so
 * every schema refuses it.
 */
function keepFractionsVisible(this: unknown, _key: string, value: unknown, context?: { source?: string }): unknown {
  if (typeof value === 'number' && Number.isInteger(value) && context?.source !== undefined) {
    if (!isWholeNumberLiteral(context.source)) return Number.NaN;
  }
  return value;
}

function decodeJsonBody(req: FastifyRequest): unknown {
  const contentType = req.headers['content-type'];
  if (typeof contentType !== 'string' || !JSON_CONTENT_TYPE.test(contentType)) {
    throw validationError('Content-Type must be application/json');
  }
  const bytes = req.body;
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw validationError('A JSON body is required');
  if (bytes.length > JSON_BODY_LIMIT) throw payloadTooLarge();
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      keepFractionsVisible as (this: unknown, key: string, value: unknown) => unknown,
    );
  } catch {
    throw validationError('The body is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw validationError('The body must be a JSON object');
  }
  return parsed;
}

function refuseBody(req: FastifyRequest): void {
  const bytes = req.body;
  if (bytes === undefined || bytes === null) return;
  if (!Buffer.isBuffer(bytes)) throw validationError('This request takes no body');
  let text: string;
  try {
    // The byte-order mark is kept, so a body that is only a mark is not empty.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw validationError('This request takes no body');
  }
  // Only JSON's own whitespace counts as empty; JSON.parse allows no other.
  if (/^[ \t\n\r]*$/.test(text)) return;
  let parsed: unknown;
  try {
    // A mark in front of a JSON text is dropped, as it is for a route with a body.
    parsed = JSON.parse(text.startsWith('\uFEFF') ? text.slice(1) : text);
  } catch {
    throw validationError('The body is not valid JSON');
  }
  // `null` is what a client that always sends JSON.stringify(body) sends when
  // it has no body, so it counts as empty (V15).
  if (parsed === null) return;
  if (typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length > 0) {
    throw validationError('This request takes no body');
  }
}

function readUpload(req: FastifyRequest, upload: { field: string; maxFileBytes: number }): UploadedFile {
  const bytes = req.body;
  if (!Buffer.isBuffer(bytes)) throw validationError('The body must be multipart/form-data');
  let file: UploadedFile;
  try {
    file = readUploadedFile(bytes, req.headers['content-type'], upload.field);
  } catch (err) {
    if (err instanceof MultipartError) throw validationError(err.message);
    throw err;
  }
  if (file.data.length > upload.maxFileBytes) throw payloadTooLarge('The file is too large');
  return file;
}

function readIdempotencyKey(req: FastifyRequest): string {
  const header = req.headers['idempotency-key'];
  if (typeof header !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(header)) {
    throw validationError('An Idempotency-Key header of 1 to 255 printable ASCII characters is required');
  }
  return header;
}

function notDeclared(name: string, option: string): never {
  throw new Error(`The handler read ctx.${name}, but its route does not declare ${option}`);
}

function send(reply: FastifyReply, result: Reply): FastifyReply {
  reply.code(result.status);
  if (result.headers) reply.headers(safeHeaders(result.headers));
  if (result.raw) {
    return reply.type(safeHeaderValue(result.raw.contentType)).send(result.raw.data);
  }
  if (result.status === 204 || result.body === undefined) return reply.send();
  return reply.type('application/json; charset=utf-8').send(JSON.stringify(result.body));
}

function define(app: FastifyInstance, kind: Kind, spec: CommonSpec<never, unknown, unknown, unknown>, roles?: readonly Role[]): void {
  if (!spec.path.startsWith('/api/')) throw new Error(`Route path must start with /api/: ${spec.path}`);
  const namesOrg = /\/:orgId(\/|$)/.test(spec.path);
  if (kind === 'org' && !namesOrg) {
    throw new Error(`An org route needs :orgId in its path: ${spec.path}`);
  }
  // Only orgRoute checks that the caller belongs to the org a path names.
  if (kind !== 'org' && namesOrg) {
    throw new Error(`A path with :orgId must be declared with orgRoute, which checks membership: ${spec.path}`);
  }
  if (spec.emptyBody && (spec.body || spec.upload)) throw new Error(`A route with emptyBody takes no body: ${spec.path}`);
  if (spec.body && spec.upload) throw new Error(`A route takes a JSON body or an upload, not both: ${spec.path}`);
  const load = spec.load as ((ctx: unknown) => Promise<unknown>) | undefined;
  const authorize = spec.authorize as ((ctx: unknown) => void | Promise<void>) | undefined;
  const authorizeWithBody = spec.authorizeWithBody as ((ctx: unknown) => void | Promise<void>) | undefined;
  const handler = spec.handler as (ctx: unknown) => Promise<Reply>;

  // Stages 1 to 3. Reads the database as it is at the moment of the call.
  const runGate = async (req: FastifyRequest): Promise<Gate> => {
    const user = kind === 'public' ? null : await authenticate(req);
    const params = readParams(req);
    const sentKey = spec.idempotencyKey ? req.headers['idempotency-key'] : undefined;
    const gate: Gate = { params, sentIdempotencyKey: typeof sentKey === 'string' ? sentKey : null, user, res: undefined };
    if (kind === 'org' && user) {
      // One statement: the membership, the role and the teams always agree.
      const member = await loadMemberAccess(db, params.orgId as string, user.id);
      gate.org = member.org;
      gate.role = member.role;
      gate.access = member.access;
    }
    // Handlers and gate functions get what they need by name, never the raw request.
    const gateCtx = {
      params,
      user,
      org: gate.org,
      role: gate.role,
      access: gate.access,
      sentIdempotencyKey: gate.sentIdempotencyKey,
    };
    if (load) gate.res = await load(gateCtx);
    if (roles && (!gate.role || !roles.includes(gate.role))) throw forbidden();
    if (authorize) await authorize({ ...gateCtx, res: gate.res });
    return gate;
  };

  app.route({
    method: spec.method,
    url: spec.path,
    bodyLimit: spec.upload ? spec.upload.maxFileBytes + MULTIPART_OVERHEAD : JSON_BODY_LIMIT,

    // Stages 1 to 3, before the body is read.
    onRequest: async (req) => {
      gates.set(req, await runGate(req));
    },

    // Stages 4 and 5.
    handler: async (req, reply) => {
      if (!gates.has(req)) throw new Error('The request skipped the gate');
      // The body is in. If the caller could hold it back, check again now,
      // before decoding any of it (see the note at the top of this file).
      if (waitedForBody(req)) gates.set(req, await runGate(req));
      const gate = gates.get(req) as Gate;
      if (spec.emptyBody) refuseBody(req);
      if (authorizeWithBody) {
        let sent: unknown;
        try {
          sent = decodeJsonBody(req);
        } catch {
          // Not a JSON object: nothing to peek at. Stage 4 answers the 400.
          sent = undefined;
        }
        const fields = sent as Record<string, unknown> | undefined;
        await authorizeWithBody({
          params: gate.params,
          user: gate.user,
          org: gate.org,
          role: gate.role,
          access: gate.access,
          res: gate.res,
          peek: (field: string) => (fields && Object.hasOwn(fields, field) ? fields[field] : undefined),
        });
      }
      const body = spec.body ? spec.body.parse(decodeJsonBody(req), '') : undefined;
      const file = spec.upload ? readUpload(req, spec.upload) : undefined;
      const idempotencyKey = spec.idempotencyKey ? readIdempotencyKey(req) : undefined;
      const rawQuery = (req.query ?? {}) as Record<string, unknown>;
      const query = spec.query ? spec.query.parse(rawQuery, 'query') : undefined;
      // A cursor belongs to one list and one caller: the same path, ids and
      // declared filters, the same user and, on an org route, the same org (D7).
      // A HEAD request answers like its GET (F4), so it takes the GET's cursors.
      const listMethod = req.method === 'HEAD' ? 'GET' : req.method;
      const cursorBinding = [
        `${listMethod} ${req.url.split('?', 1)[0]}`,
        JSON.stringify(query ?? {}),
        `user ${gate.user?.id ?? '-'}`,
        `org ${gate.org?.id ?? '-'}`,
      ].join('\n');
      const page = spec.paginated ? parsePageRequest(rawQuery, cursorBinding) : undefined;
      const ctx = {
        // Lets a long handler stop work for a client that has gone away.
        signal: clientGoneSignal(reply.raw),
        params: gate.params,
        sentIdempotencyKey: gate.sentIdempotencyKey,
        user: gate.user,
        org: gate.org,
        role: gate.role,
        access: gate.access,
        res: gate.res,
        get body() {
          return spec.body ? body : notDeclared('body', 'body');
        },
        get query() {
          return spec.query ? query : notDeclared('query', 'query');
        },
        get page() {
          return page ?? notDeclared('page', 'paginated: true');
        },
        paginate<R extends { seq: number }, T>(rows: R[], serialize: (row: R) => T): Page<T> {
          return buildPage(page ?? notDeclared('paginate', 'paginated: true'), rows, serialize);
        },
        get idempotencyKey() {
          return idempotencyKey ?? notDeclared('idempotencyKey', 'idempotencyKey: true');
        },
        get file() {
          return file ?? notDeclared('file', 'upload');
        },
      };
      return send(reply, await handler(ctx));
    },
  });
}

/** A route anyone may call. The Authorization header is not read. */
export function publicRoute<TRes = undefined, TBody = undefined, TQuery = undefined>(
  app: FastifyInstance,
  spec: PublicRouteSpec<TRes, TBody, TQuery>,
): void {
  define(app, 'public', spec as unknown as CommonSpec<never, unknown, unknown, unknown>);
}

/** A route for any signed-in user. `ctx.user` is the caller. */
export function userRoute<TRes = undefined, TBody = undefined, TQuery = undefined>(
  app: FastifyInstance,
  spec: UserRouteSpec<TRes, TBody, TQuery>,
): void {
  define(app, 'user', spec as unknown as CommonSpec<never, unknown, unknown, unknown>);
}

/**
 * A route inside an org (the path has `:orgId`). A caller who is not a member
 * gets 404; a member whose role is not in `roles` gets 403. `ctx.org` and
 * `ctx.role` are set.
 */
export function orgRoute<TRes = undefined, TBody = undefined, TQuery = undefined>(
  app: FastifyInstance,
  spec: OrgRouteSpec<TRes, TBody, TQuery>,
): void {
  define(app, 'org', spec as unknown as CommonSpec<never, unknown, unknown, unknown>, spec.roles);
}
