// What the process does when an error escapes every handler: an uncaught
// exception or an unhandled promise rejection.
//
// It logs the error and carries on. Ending the process would drop every
// request in flight, and anyone who found an input that causes such an
// error could then interrupt the service at will. Carrying on is safe here
// because the state that matters is in the database and every request works
// in its own transaction: an escaped error leaves at most one request
// without an answer.
//
// The exception is a storm. If errors keep escaping (more than `limit`
// within `windowMs`), something is broken for good, and the process exits
// so that it is started again clean.
//
// This file has no imports so that a test can load it directly.

export class FaultBudget {
  private readonly times: number[] = [];
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(limit = 20, windowMs = 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  /** Records one escaped error. Returns true when the process should exit and be restarted. */
  record(now = Date.now()): boolean {
    this.times.push(now);
    while (this.times.length > 0 && (this.times[0] as number) <= now - this.windowMs) this.times.shift();
    return this.times.length > this.limit;
  }
}
