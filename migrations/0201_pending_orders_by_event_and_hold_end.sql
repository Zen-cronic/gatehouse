-- Lapsed holds are looked up per event: by an order being created, by a read
-- that shows `remaining`, by a waitlist join, a quantity edit, a CSV import
-- and a promo code check. This index holds only pending orders, by event and
-- then by the end of the hold, so each of those reads touches the lapsed
-- orders of its own event and nothing else, however many lapsed orders other
-- events have. orders_pending_expiry_idx (all events, by hold end) stays for
-- the sweeper, which takes the oldest lapsed orders wherever they are.
CREATE INDEX orders_event_pending_expiry_idx ON orders (event_id, expires_at) WHERE status = 'pending';
