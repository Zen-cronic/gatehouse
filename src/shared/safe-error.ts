// What is safe to log about an unexpected error. A database error's message
// and detail can quote the values of a failed statement, so for those only
// the error code and the names of the objects involved are kept.

interface PgErrorFields {
  code?: unknown;
  severity?: unknown;
  constraint?: unknown;
  table?: unknown;
  column?: unknown;
  routine?: unknown;
}

function stackFrames(err: Error): string[] {
  return (err.stack ?? '')
    .split('\n')
    .filter((line) => line.trimStart().startsWith('at '))
    .slice(0, 12)
    .map((line) => line.trim());
}

export function describeError(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { type: typeof err };
  const fields = err as Error & PgErrorFields;
  if (typeof fields.severity === 'string' && typeof fields.code === 'string') {
    return {
      type: 'DatabaseError',
      pg_code: fields.code,
      constraint: fields.constraint,
      table: fields.table,
      column: fields.column,
      routine: fields.routine,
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
