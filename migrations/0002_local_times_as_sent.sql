-- Local event times are stored and returned exactly as the caller sent them
-- (D18): YYYY-MM-DDTHH:mm or YYYY-MM-DDTHH:mm:ss. The first migration only
-- allowed the form with seconds.

ALTER TABLE events
  DROP CONSTRAINT events_starts_local_format,
  DROP CONSTRAINT events_ends_local_format,
  ADD CONSTRAINT events_starts_local_format CHECK (starts_at_local ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$'),
  ADD CONSTRAINT events_ends_local_format CHECK (ends_at_local ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$');
