-- The deliveries list shows finished attempts in the order they finished.
-- `listed_seq` is taken when an attempt's outcome is recorded, under a lock on
-- its webhook row, so the attempts a reader can see are always a prefix of
-- that order: a cursor never moves past an attempt that can still appear.
-- `finished_at` is the attempt's `created_at` in the list.

ALTER TABLE webhook_delivery_attempts
  ADD COLUMN listed_seq bigint,
  ADD COLUMN finished_at timestamptz;

CREATE SEQUENCE webhook_attempt_listing_seq;

UPDATE webhook_delivery_attempts
   SET listed_seq = seq, finished_at = created_at
 WHERE error IS DISTINCT FROM 'sending';

SELECT setval('webhook_attempt_listing_seq', GREATEST((SELECT max(seq) FROM webhook_delivery_attempts), 1));

CREATE INDEX webhook_delivery_attempts_listing_idx
  ON webhook_delivery_attempts (webhook_id, listed_seq)
  WHERE listed_seq IS NOT NULL;
