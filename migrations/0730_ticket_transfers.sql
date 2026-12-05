-- Addendum B, part 4: ticket transfers. A holder can pass a ticket on at
-- most 3 times; each transfer changes its holder and its code. Every
-- existing ticket starts at 0 transfers, so a database created before this
-- migration behaves exactly as it did.
--
-- Looking a ticket up by its holder's email without regard to case needs no
-- new index: `holder_email` and `users.email` are both stored lower-cased
-- (the CHECK constraints of 0001), so an exact match on the lower-cased
-- address uses `tickets_holder_seq_idx`.
--
-- The API's database role gets its privileges from the migrate service,
-- which grants them again after every migration run.

ALTER TABLE tickets
  ADD COLUMN transfer_count integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT tickets_transfer_count_check CHECK (transfer_count BETWEEN 0 AND 3);

ALTER TABLE webhooks DROP CONSTRAINT webhooks_events_check;
ALTER TABLE webhooks ADD CONSTRAINT webhooks_events_check CHECK (
  cardinality(events) >= 1
  AND events <@ ARRAY['order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled',
                      'ticket.transferred']
);

ALTER TABLE webhook_events DROP CONSTRAINT webhook_events_type_check;
ALTER TABLE webhook_events ADD CONSTRAINT webhook_events_type_check CHECK (
  type IN ('order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled',
           'ticket.transferred')
);
