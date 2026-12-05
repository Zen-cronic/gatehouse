import type { Tx } from '../../db/pool';
import type { EventRow } from '../../shared/rows';

// The event-cancellation seam. The cancel route runs in one transaction: it
// locks the event, sets its status to `cancelled`, calls the registered
// handler with that transaction and the updated event row, and enqueues the
// `event.cancelled` webhook last (D33). The module that owns orders, tickets,
// refunds, the ledger and the waitlist registers the handler that voids,
// refunds, cancels and clears.
//
// The handler must only touch the database through `tx`: the transaction is
// run again from the start after a deadlock or a serialization failure, so
// the handler may be called more than once for one request. A throw rolls the
// whole cancellation back.

export type EventCancelHandler = (tx: Tx, event: EventRow) => Promise<void>;

let handler: EventCancelHandler = async () => undefined;

/** Registers what cancelling an event does to its orders, tickets, refunds and waitlist. The default does nothing. */
export function setEventCancelHandler(fn: EventCancelHandler): void {
  handler = fn;
}

/** Runs the registered handler. Called by the cancel route only. */
export function runEventCancelHandler(tx: Tx, event: EventRow): Promise<void> {
  return handler(tx, event);
}
