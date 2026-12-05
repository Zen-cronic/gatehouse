// What is safe to log about an unexpected error. A database error's message,
// detail and context can quote the values of a failed statement, so for those
// only the error code and the names of the objects involved are kept.
//
// This file has no imports so that a test can load it directly.

interface PgErrorFields {
  code?: unknown;
  severity?: unknown;
  constraint?: unknown;
  table?: unknown;
  column?: unknown;
  routine?: unknown;
  position?: unknown;
}

const MAX_FRAMES = 12;

/**
 * The call frames of an error, without its message. A stack is the header
 * ("Name: message", where the message may span lines) followed by the
 * frames. The header is removed by its exact text, never by guessing which
 * lines look like frames, because a message line can look like one. When
 * the header is not what the error's current name and message give (the
 * message was changed after the stack was captured), no stack is returned:
 * there is then no safe way to tell message text from frames.
 */
function stackFrames(err: Error): string[] {
  const stack = typeof err.stack === 'string' ? err.stack : '';
  const message = typeof err.message === 'string' ? err.message : '';
  let framesStart: number;
  if (message === '') {
    // The header is one line holding only the error's name.
    framesStart = stack.indexOf('\n');
  } else {
    // The header is "<name>: <message>": the message must sit on the first
    // line, after a prefix with no line break, and be followed by a line break.
    const at = stack.indexOf(message);
    const end = at + message.length;
    if (at === -1 || stack.slice(0, at).includes('\n') || stack[end] !== '\n') return [];
    framesStart = end;
  }
  if (framesStart === -1) return [];
  return stack
    .slice(framesStart + 1)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at '))
    .slice(0, MAX_FRAMES);
}

export function describeError(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { type: typeof err };
  const fields = err as Error & PgErrorFields;
  if (typeof fields.severity === 'string' && typeof fields.code === 'string') {
    // Only identifiers chosen by this code base or by PostgreSQL itself:
    // never message, detail, hint or where.
    return {
      type: 'DatabaseError',
      pg_code: fields.code,
      constraint: fields.constraint,
      table: fields.table,
      column: fields.column,
      routine: fields.routine,
      position: fields.position,
      stack: stackFrames(err),
    };
  }
  return {
    type: err.name,
    error_code: typeof fields.code === 'string' ? fields.code : undefined,
    message: err.message.slice(0, 300),
    stack: stackFrames(err),
  };
}
