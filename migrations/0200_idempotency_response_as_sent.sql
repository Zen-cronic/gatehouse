-- A replayed response must be the first response byte for byte. jsonb keeps
-- the value but not the text: it reorders object keys. json keeps the text
-- exactly as it was stored.
ALTER TABLE idempotency_keys
  ALTER COLUMN response_body TYPE json USING response_body::json;
