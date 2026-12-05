-- A ledger entry's created_at is the moment the entry is written, not the
-- moment its transaction began. The list is ordered by seq, which is given
-- when the row is inserted; a payment that waited for a lock used to carry
-- its transaction's earlier start time and so could show an earlier time
-- after a later one. With the clock read at the insert, time and sequence
-- agree. Existing rows are not touched (the table is append-only).

ALTER TABLE ledger_entries
  ALTER COLUMN created_at SET DEFAULT clock_timestamp();
