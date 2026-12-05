import Fastify, { LogController } from 'fastify';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Socket } from 'node:net';
import { describeError } from '../shared/safe-error';
import { AppError, errorBody } from './errors';
import type { ErrorCode } from './errors';
import { safeHeaders } from './headers';

// The HTTP application: one Fastify instance with the body handling, the
// error body, the 404 for unknown routes and the request log that every
// route shares. Routes are added by the modules through src/http/route.ts.

const JSON_TYPE = 'application/json; charset=utf-8';

interface ErrorResponse {
  status: number;
  code: ErrorCode;
  message: string;
  headers?: Record<string, string>;
}

const INTERNAL_ERROR: ErrorResponse = { status: 500, code: 'internal_error', message: 'Something went wrong' };

/** Maps anything thrown during a request to the response the client gets. */
export function toErrorResponse(err: unknown): ErrorResponse {
  if (err instanceof AppError) {
    return { status: err.status, code: err.code, message: err.message, headers: err.headers };
  }
  if (typeof err !== 'object' || err === null) return INTERNAL_ERROR;
  const fields = err as { code?: unknown; statusCode?: unknown; severity?: unknown; constraint?: unknown };

  // Errors raised by PostgreSQL.
  if (typeof fields.severity === 'string' && typeof fields.code === 'string') {
    // Class 22 is "data exception": a value the database cannot store, such
    // as a NUL character or a number out of range. Input validation should
    // catch these first; this keeps a miss from becoming a 500.
    if (fields.code.startsWith('22')) {
      return { status: 400, code: 'validation_error', message: 'The request contains a value that is not valid' };
    }
    // The stock CHECK refused an oversell that application code let through.
    if (fields.code === '23514' && fields.constraint === 'ticket_types_stock_check') {
      return { status: 409, code: 'sold_out', message: 'Not enough tickets remain' };
    }
    return INTERNAL_ERROR;
  }

  // Errors raised by the framework while reading the request.
  const status = typeof fields.statusCode === 'number' ? fields.statusCode : 500;
  if (status === 413) return { status: 413, code: 'payload_too_large', message: 'The request body is too large' };
  if (status === 404) return { status: 404, code: 'not_found', message: 'Not found' };
  if (status >= 400 && status < 500) {
    return { status: 400, code: 'validation_error', message: 'The request could not be read' };
  }
  return INTERNAL_ERROR;
}

function serializeLoggedError(err: unknown): { [key: string]: unknown; type: string; message: string; stack: string } {
  const safe = describeError(err);
  return {
    ...safe,
    type: typeof safe.type === 'string' ? safe.type : 'Error',
    message: typeof safe.message === 'string' ? safe.message : '',
    stack: Array.isArray(safe.stack) ? safe.stack.join('\n') : '',
  };
}

function sendError(reply: FastifyReply, response: ErrorResponse): FastifyReply {
  if (response.headers) reply.headers(safeHeaders(response.headers));
  return reply
    .code(response.status)
    .type(JSON_TYPE)
    .send(JSON.stringify(errorBody(response.code, response.message)));
}

/** How much of a refused body is still read and thrown away, and for how long. */
const REFUSED_BODY_DRAIN_BYTES = 16 * 1024 * 1024;
const REFUSED_BODY_DRAIN_MS = 10_000;

/**
 * An answer can be sent before the body has all arrived: a body over the
 * route's limit is refused with 413, and the gate answers 401, 403 or 404
 * before it reads the body. For a 413 Fastify marks the answer `Connection: close`, and Node closes
 * the socket as soon as the answer is written, while the client may still be
 * sending: the client's next write meets a reset and it never reads the 413.
 * Instead the connection stays open and the rest of the body is read and
 * discarded (never kept), up to 16 MiB more or for 10 seconds, whichever comes
 * first; past that the socket is closed. A client that asked for
 * `Connection: close` gets the same: the socket is kept open for the drain
 * (Node would otherwise close it as soon as the 413 is written) and closed
 * once the body has all arrived. When the drain ends, its listeners go, so a
 * kept-alive socket holds nothing of the refused request.
 */
const draining = new WeakSet<FastifyRequest>();

/** True when the request announced a body and not all of it has arrived. */
function bodyStillArriving(req: FastifyRequest): boolean {
  const incoming = req.raw;
  if (incoming.complete || draining.has(req)) return false;
  const length = req.headers['content-length'];
  return req.headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0');
}

function drainRefusedBody(req: FastifyRequest, reply: FastifyReply): void {
  const incoming = req.raw;
  if (incoming.complete) return;
  draining.add(req);
  const socket = incoming.socket;
  const clientAskedClose = !reply.raw.shouldKeepAlive;
  reply.removeHeader('connection');
  reply.raw.shouldKeepAlive = true;
  let left = REFUSED_BODY_DRAIN_BYTES;
  const stop = (): void => {
    clearTimeout(deadline);
    incoming.removeListener('data', count);
    incoming.removeListener('end', finished);
    socket.removeListener('close', stop);
  };
  const cut = (): void => {
    stop();
    socket.destroy();
  };
  const finished = (): void => {
    stop();
    if (clientAskedClose) socket.end();
  };
  const count = (chunk: Buffer): void => {
    left -= chunk.length;
    if (left < 0) cut();
  };
  const deadline = setTimeout(cut, REFUSED_BODY_DRAIN_MS);
  deadline.unref();
  incoming.on('data', count);
  incoming.once('end', finished);
  socket.once('close', stop);
  incoming.resume();
}

function routeLabel(req: FastifyRequest): string {
  // The route pattern, never the raw URL: ids and query strings stay out of the log.
  return req.is404 ? 'unmatched' : (req.routeOptions.url ?? 'unmatched');
}

/** Answers a request the HTTP parser rejected (bad syntax, oversized headers). */
function clientErrorHandler(err: Error & { code?: string }, socket: Socket): void {
  if (err.code === 'ECONNRESET' || !socket.writable) {
    socket.destroy();
    return;
  }
  const overflow = err.code === 'HPE_HEADER_OVERFLOW';
  const body = JSON.stringify(
    overflow
      ? errorBody('payload_too_large', 'The request headers are too large')
      : errorBody('validation_error', 'The request could not be read'),
  );
  socket.end(
    `HTTP/1.1 ${overflow ? '413 Payload Too Large' : '400 Bad Request'}\r\n` +
      `Content-Type: ${JSON_TYPE}\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
}

const NOT_FOUND: ErrorResponse = { status: 404, code: 'not_found', message: 'Not found' };

// Longer than any URL the server reads: Node caps the request line and the
// headers together at 16 KB.
const MAX_PARAM_LENGTH = 65_536;

export function buildApp(): FastifyInstance {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL || 'info',
      // Any error that reaches the log is reduced to what is safe to print.
      serializers: { err: serializeLoggedError },
      // Nothing below logs headers or bodies; this is a second line of defence.
      redact: {
        paths: [
          'authorization',
          'password',
          'token',
          'card_number',
          'secret',
          '*.authorization',
          '*.password',
          '*.token',
          '*.card_number',
          '*.secret',
          'req.headers',
        ],
        censor: '[redacted]',
      },
    },
    // The built-in request log is replaced by the single onResponse line below.
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 1_048_576,
    // A path id of any length reaches the route, so a protected route still
    // answers 401 before the id is checked (D1). The id check is the route's.
    routerOptions: { maxParamLength: MAX_PARAM_LENGTH },
    requestTimeout: 30_000,
    return503OnClosing: false,
    clientErrorHandler,
    // A URL that cannot be decoded names no route.
    frameworkErrors: (_err, _req, reply) => {
      void sendError(reply, { status: 404, code: 'not_found', message: 'Not found' });
    },
  });

  // Bodies are kept as raw bytes and decoded by the route helper only after
  // the caller has passed authentication and authorization (see route.ts).
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body);
  });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
    // Unknown path or wrong method (D5): answered here, before the body is
    // read, so nothing about the body can change the answer.
    if (req.is404) return sendError(reply, NOT_FOUND);
    return undefined;
  });

  // An answer sent while the body is still arriving (a 401, 403 or 404 from
  // the gate, a 413 over the size limit, any other early answer): the rest of
  // the body is read and discarded within a bound, so the client can read the
  // answer and no connection reads without limit.
  app.addHook('onSend', async (req, reply, payload) => {
    if (bodyStillArriving(req)) drainRefusedBody(req, reply);
    return payload;
  });

  app.addHook('onResponse', async (req, reply) => {
    req.log.info(
      {
        method: req.method,
        route: routeLabel(req),
        status: reply.statusCode,
        ms: Math.round(reply.elapsedTime),
      },
      'request',
    );
  });

  // Unknown path or wrong method (D5).
  app.setNotFoundHandler((_req, reply) => {
    void sendError(reply, NOT_FOUND);
  });

  app.setErrorHandler((err: FastifyError, req, reply) => {
    // An unmatched request stays a 404 whatever else went wrong with it.
    const response = req.is404 ? NOT_FOUND : toErrorResponse(err);
    if (response.status >= 500) {
      req.log.error({ method: req.method, route: routeLabel(req), error: describeError(err) }, 'unhandled error');
    }
    void sendError(reply, response);
  });

  return app;
}
