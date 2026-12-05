import type { ServerResponse } from 'node:http';

/**
 * A signal for a handler that is aborted when the client's connection closes
 * before the response is complete, so long work can stop for a client that
 * has gone away. A client that left before this is called (while the gate
 * or the body was read) has already had its `close` event, so the signal is
 * aborted at once.
 */
export function clientGoneSignal(response: ServerResponse): AbortSignal {
  const closed = new AbortController();
  const abortIfUnfinished = (): void => {
    if (!response.writableFinished) closed.abort();
  };
  if (response.destroyed || response.socket?.destroyed === true) abortIfUnfinished();
  else response.once('close', abortIfUnfinished);
  return closed.signal;
}
