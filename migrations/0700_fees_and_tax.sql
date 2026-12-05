-- Addendum B, part 2: fees and tax. A ticket type can carry a service fee
-- per ticket and an event a tax rate. What each ticket costs is fixed when
-- its order is created: the order's lines keep it per unit, the tickets copy
-- it when they are issued, and the order keeps the five totals.
--
-- Nothing that exists changes meaning. Every new amount defaults to 0, so a
-- ticket type has no fee, an event no tax, and an existing order, line and
-- ticket cost exactly what they did: the price paid is the price, the fee
-- and the tax are 0, and a void ticket's refunded amount is what was paid
-- back for it. A database created before this migration upgrades in place.
--
-- The API's database role gets its privileges from the migrate service,
-- which grants them again after every migration run.

ALTER TABLE ticket_types
  ADD COLUMN fee_cents integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT ticket_types_fee_check CHECK (fee_cents BETWEEN 0 AND 100000000);

-- Basis points: 1,300 is 13%. At most 25%.
ALTER TABLE events
  ADD COLUMN tax_rate_bps integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT events_tax_rate_check CHECK (tax_rate_bps BETWEEN 0 AND 2500);

-- Per unit of the line, fixed at order time. unit_price_cents stays the
-- ticket type's price before any discount; the price paid for one ticket is
-- unit_price_cents - unit_discount_cents.
ALTER TABLE order_items
  ADD COLUMN unit_discount_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN unit_fee_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN unit_tax_cents integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT order_items_discount_check CHECK (unit_discount_cents BETWEEN 0 AND unit_price_cents),
  ADD CONSTRAINT order_items_fee_check CHECK (unit_fee_cents >= 0),
  ADD CONSTRAINT order_items_tax_check CHECK (unit_tax_cents >= 0);

-- The order's totals, each a sum over its tickets. The subtotal of an
-- existing order is its total: it had no discount, fee or tax.
ALTER TABLE orders
  ADD COLUMN subtotal_cents bigint,
  ADD COLUMN discount_cents bigint NOT NULL DEFAULT 0,
  ADD COLUMN fees_cents bigint NOT NULL DEFAULT 0,
  ADD COLUMN tax_cents bigint NOT NULL DEFAULT 0;
UPDATE orders SET subtotal_cents = total_cents;
ALTER TABLE orders
  ALTER COLUMN subtotal_cents SET NOT NULL,
  ADD CONSTRAINT orders_amounts_check CHECK (
    subtotal_cents >= 0 AND discount_cents BETWEEN 0 AND subtotal_cents AND fees_cents >= 0 AND tax_cents >= 0
  ),
  ADD CONSTRAINT orders_total_adds_up CHECK (total_cents = subtotal_cents - discount_cents + fees_cents + tax_cents);

-- A ticket's own amounts, copied from its order line when it is issued.
-- price_cents stays the ticket type's price before any discount; the price
-- paid is price_cents - discount_cents. refunded_cents is set by the
-- statement that makes the ticket void, and only then.
ALTER TABLE tickets
  ADD COLUMN discount_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN fee_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN tax_cents integer NOT NULL DEFAULT 0,
  ADD COLUMN refunded_cents integer,
  ADD CONSTRAINT tickets_discount_check CHECK (discount_cents BETWEEN 0 AND price_cents),
  ADD CONSTRAINT tickets_fee_check CHECK (fee_cents >= 0),
  ADD CONSTRAINT tickets_tax_check CHECK (tax_cents >= 0);

-- Tickets that are already void: one paid back by a refund got its price
-- back; one that nobody paid for (a free order, an import) got 0. Void
-- tickets refuse every update (migration 0300), so that guard is off for
-- this one statement; the table is locked by this transaction meanwhile.
ALTER TABLE tickets DISABLE TRIGGER tickets_void_is_final;
UPDATE tickets
   SET refunded_cents = CASE WHEN refund_id IS NULL THEN 0 ELSE price_cents END
 WHERE status = 'void';
ALTER TABLE tickets ENABLE TRIGGER tickets_void_is_final;

ALTER TABLE tickets
  ADD CONSTRAINT tickets_refunded_check CHECK (
    (status = 'void') = (refunded_cents IS NOT NULL)
    AND (refunded_cents IS NULL OR refunded_cents BETWEEN 0 AND price_cents - discount_cents + fee_cents + tax_cents)
  );

-- How much of a refund is fees and how much is tax. A refund keeps the
-- fees; an event cancellation pays them back too.
ALTER TABLE refunds
  ADD COLUMN fees_cents bigint NOT NULL DEFAULT 0,
  ADD COLUMN tax_cents bigint NOT NULL DEFAULT 0,
  ADD CONSTRAINT refunds_parts_check CHECK (fees_cents >= 0 AND tax_cents >= 0 AND fees_cents + tax_cents <= amount_cents);

-- The fee and tax parts of each ledger entry: what a payment charged and
-- what a refund paid back. The ledger summary's fees_cents and tax_cents
-- are sums of these, read with the entries in one statement. Adding a
-- column with a constant default rewrites no row, so the append-only guard
-- on this table is not involved.
ALTER TABLE ledger_entries
  ADD COLUMN fees_cents bigint NOT NULL DEFAULT 0,
  ADD COLUMN tax_cents bigint NOT NULL DEFAULT 0,
  ADD CONSTRAINT ledger_entries_parts_check CHECK (fees_cents >= 0 AND tax_cents >= 0 AND fees_cents + tax_cents <= amount_cents);

-- The owner's totals are answered from this index alone; it now carries the two new parts.
DROP INDEX ledger_entries_org_type_idx;
CREATE INDEX ledger_entries_org_type_idx ON ledger_entries (org_id, type) INCLUDE (amount_cents, fees_cents, tax_cents);
