-- A ticket type's sales window is kept to the millisecond, so two times sent
-- within the same second stay in the order they were sent, both when the
-- window is checked and when the server decides whether sales are open.
-- Responses still show whole seconds (D3).

ALTER TABLE ticket_types
  ALTER COLUMN sales_start TYPE timestamptz(3),
  ALTER COLUMN sales_end TYPE timestamptz(3);
