-- Addendum B, part 3: reserved seats. A ticket type can be a list of named
-- seats. Nothing that exists changes meaning: every existing ticket type is
-- unseated, every existing ticket has no seat, and the stock counters of an
-- unseated ticket type are read and written exactly as before.
--
-- The API's database role gets its privileges on the new tables from the
-- migrate service, which grants them again after every migration run.

ALTER TABLE ticket_types
  ADD COLUMN seated boolean NOT NULL DEFAULT false;

-- One row per seat of a seated ticket type. The row is the seat's one holder
-- slot: it names at most one order and at most one ticket, so a seat cannot
-- be held or sold twice whatever the code above it does.
--   available  nobody holds it
--   held       a pending order holds it (order_id)
--   sold       a live ticket of a paid order sits in it (order_id, ticket_id)
-- `position` is the place of the label in the list the ticket type was
-- created with, from 1. `label_key` is the label in lower case: labels are
-- ASCII letters, digits and hyphens, so lower-casing is exact.
CREATE TABLE seats (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_type_id uuid NOT NULL REFERENCES ticket_types (id),
  position       integer NOT NULL,
  label          text NOT NULL,
  label_key      text NOT NULL,
  status         text NOT NULL DEFAULT 'available',
  order_id       uuid REFERENCES orders (id),
  ticket_id      uuid REFERENCES tickets (id),
  CONSTRAINT seats_position_key UNIQUE (ticket_type_id, position),
  CONSTRAINT seats_label_key UNIQUE (ticket_type_id, label_key),
  CONSTRAINT seats_position_check CHECK (position BETWEEN 1 AND 5000),
  CONSTRAINT seats_label_check CHECK (label ~ '^[A-Za-z0-9-]{1,10}$'),
  CONSTRAINT seats_label_key_check CHECK (label_key = lower(label)),
  CONSTRAINT seats_status_check CHECK (status IN ('available', 'held', 'sold')),
  CONSTRAINT seats_holder_check CHECK (
    (status = 'available' AND order_id IS NULL AND ticket_id IS NULL)
    OR (status = 'held' AND order_id IS NOT NULL AND ticket_id IS NULL)
    OR (status = 'sold' AND order_id IS NOT NULL AND ticket_id IS NOT NULL)
  )
);
-- The seats an order holds, and the seat of a ticket (one seat at most).
CREATE INDEX seats_order_idx ON seats (order_id) WHERE order_id IS NOT NULL;
CREATE UNIQUE INDEX seats_ticket_key ON seats (ticket_id) WHERE ticket_id IS NOT NULL;
-- The next free seat for a waitlist promotion, and the seats to give back.
CREATE INDEX seats_status_idx ON seats (ticket_type_id, status, position);

-- The seats an order line asked for. It stays when the order is cancelled,
-- expires or is refunded, so the order still says which seats it was for.
CREATE TABLE order_seats (
  order_id       uuid NOT NULL,
  ticket_type_id uuid NOT NULL,
  seat_id        uuid NOT NULL REFERENCES seats (id),
  PRIMARY KEY (order_id, seat_id),
  CONSTRAINT order_seats_line_fkey FOREIGN KEY (order_id, ticket_type_id)
    REFERENCES order_items (order_id, ticket_type_id) ON DELETE CASCADE
);
CREATE INDEX order_seats_seat_idx ON order_seats (seat_id);

-- The seat of a ticket: the row and the label as created. Both are null for
-- a ticket of an unseated type. A transfer changes neither.
ALTER TABLE tickets
  ADD COLUMN seat_id uuid REFERENCES seats (id),
  ADD COLUMN seat text,
  ADD CONSTRAINT tickets_seat_check CHECK ((seat_id IS NULL) = (seat IS NULL));
-- At most one live ticket per seat. A void ticket keeps its seat on record.
CREATE UNIQUE INDEX tickets_live_seat_key ON tickets (seat_id) WHERE seat_id IS NOT NULL AND status <> 'void';
