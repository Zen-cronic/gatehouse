-- A void ticket never changes again. A ticket becomes void when a refund or
-- an event cancellation pays it back, and that same statement records the
-- refund on the row. Refusing every later update means that, whatever the
-- application code does, a void ticket cannot be made valid, checked in,
-- pointed at another refund or voided (and so paid back) a second time.

CREATE FUNCTION tickets_void_is_final() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'a void ticket cannot change'
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER tickets_void_is_final
  BEFORE UPDATE ON tickets
  FOR EACH ROW
  WHEN (OLD.status = 'void')
  EXECUTE FUNCTION tickets_void_is_final();
