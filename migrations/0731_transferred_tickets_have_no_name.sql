-- A transferred ticket has no holder name (decision T12 in
-- docs/decisions/transfers.md). One earlier build copied the recipient's
-- account name onto the ticket; this clears it on every ticket that was ever
-- transferred, void ones included. A ticket never transferred keeps its name.
--
-- The void-is-final trigger (0300) refuses any update of a void ticket, so it
-- is switched off for this one statement and on again in the same
-- transaction. Nothing else changes on those rows.

ALTER TABLE tickets DISABLE TRIGGER tickets_void_is_final;
UPDATE tickets SET holder_name = '' WHERE transfer_count > 0 AND holder_name <> '';
ALTER TABLE tickets ENABLE TRIGGER tickets_void_is_final;

-- Webhook payloads queued by that build carry the name too; clear it from
-- the stored ticket.transferred payloads (still undelivered or not).
UPDATE webhook_events
   SET payload = jsonb_set(payload, '{ticket,holder_name}', '""'::jsonb)
 WHERE type = 'ticket.transferred'
   AND payload #>> '{ticket,holder_name}' IS DISTINCT FROM '';
