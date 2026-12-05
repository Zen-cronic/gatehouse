-- Deleting a webhook marks it instead of removing the row. The outbox
-- (enqueueWebhookEvent) inserts delivery rows that reference webhooks; if the
-- row vanished between that insert's read and its foreign key check, the
-- triggering action (a payment, a check-in, a cancellation) would fail. A
-- deleted webhook keeps its row, loses its secret, and the worker drops any
-- delivery that still points at it.

ALTER TABLE webhooks ADD COLUMN deleted_at timestamptz;

CREATE INDEX webhooks_org_live_seq_idx ON webhooks (org_id, seq) WHERE deleted_at IS NULL;

-- A claim's token. A worker changes a delivery row only while the row still
-- carries the token of its own claim, so a worker whose claim lapsed cannot
-- touch a row another worker has claimed since.
ALTER TABLE webhook_deliveries ADD COLUMN lease uuid;
