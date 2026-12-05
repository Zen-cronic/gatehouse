-- Gatehouse schema: every table for the whole spec.
--
-- Conventions
--   id          random UUID, the only id clients see
--   seq         identity column: creation order, used for "oldest first" lists and cursors
--   *_cents     integer cents; bigint where values are summed
--   timestamps  timestamptz, UTC. Columns typed timestamptz(0) hold whole seconds,
--               so the stored value is exactly what responses show.

-- Identity

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq           bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  email         text NOT NULL,
  name          text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_lowercase CHECK (email = lower(email))
);
CREATE UNIQUE INDEX users_email_key ON users (email);

-- One row per login. The bearer token itself is never stored, only its SHA-256.
CREATE TABLE sessions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash bytea NOT NULL,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX sessions_token_hash_key ON sessions (token_hash);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

-- Failed logins only, per lower-cased email, for the sliding 60 second limit.
CREATE TABLE login_attempts (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email        text NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_email_idx ON login_attempts (email, attempted_at);

-- Organizations and members

CREATE TABLE orgs (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq        bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  name       text NOT NULL,
  slug       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orgs_slug_format CHECK (slug ~ '^[a-z0-9-]{3,40}$')
);
CREATE UNIQUE INDEX orgs_slug_key ON orgs (slug);

CREATE TABLE memberships (
  org_id     uuid NOT NULL REFERENCES orgs (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role       text NOT NULL,
  seq        bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id),
  CONSTRAINT memberships_role_check CHECK (role IN ('owner', 'staff'))
);
CREATE INDEX memberships_org_seq_idx ON memberships (org_id, seq);
CREATE INDEX memberships_user_seq_idx ON memberships (user_id, seq);

-- Events

CREATE TABLE events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq             bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id          uuid NOT NULL REFERENCES orgs (id),
  title           text NOT NULL,
  description     text NOT NULL DEFAULT '',
  timezone        text NOT NULL,
  -- Wall-clock times as sent, in the canonical form YYYY-MM-DDTHH:mm:ss.
  starts_at_local text NOT NULL,
  ends_at_local   text NOT NULL,
  starts_at       timestamptz(0) NOT NULL,
  ends_at         timestamptz(0) NOT NULL,
  status          text NOT NULL DEFAULT 'draft',
  -- True while a row exists in event_covers; kept in step by the cover upload.
  has_cover       boolean NOT NULL DEFAULT false,
  published_at    timestamptz,
  cancelled_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT events_status_check CHECK (status IN ('draft', 'published', 'cancelled')),
  CONSTRAINT events_ends_after_start CHECK (ends_at > starts_at),
  CONSTRAINT events_starts_local_format CHECK (starts_at_local ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$'),
  CONSTRAINT events_ends_local_format CHECK (ends_at_local ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$')
);
CREATE INDEX events_org_seq_idx ON events (org_id, seq);
CREATE INDEX events_published_seq_idx ON events (seq) WHERE status = 'published';
CREATE INDEX events_org_published_seq_idx ON events (org_id, seq) WHERE status = 'published';

-- Cover images live in the database (one per event, replaced on upload).
CREATE TABLE event_covers (
  event_id     uuid PRIMARY KEY REFERENCES events (id) ON DELETE CASCADE,
  content_type text NOT NULL,
  bytes        bytea NOT NULL,
  byte_size    integer NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT event_covers_type_check CHECK (content_type IN ('image/png', 'image/jpeg')),
  CONSTRAINT event_covers_size_check CHECK (byte_size BETWEEN 1 AND 5242880)
);

-- Ticket types and stock.
--
-- Stock is two counters on the row, changed only while the row is locked:
--   held  units reserved by pending orders that have not expired or been released
--   sold  units with a live ticket (valid or checked in), comps included
-- remaining = quantity - held - sold. The stock CHECK makes an oversell
-- impossible even if application code is wrong.
CREATE TABLE ticket_types (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq           bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  event_id      uuid NOT NULL REFERENCES events (id),
  name          text NOT NULL,
  price_cents   integer NOT NULL,
  quantity      integer NOT NULL,
  max_per_order integer NOT NULL DEFAULT 10,
  sales_start   timestamptz(0),
  sales_end     timestamptz(0),
  held          integer NOT NULL DEFAULT 0,
  sold          integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ticket_types_price_check CHECK (price_cents BETWEEN 0 AND 100000000),
  CONSTRAINT ticket_types_quantity_check CHECK (quantity BETWEEN 1 AND 1000000),
  CONSTRAINT ticket_types_max_per_order_check CHECK (max_per_order BETWEEN 1 AND 1000),
  CONSTRAINT ticket_types_held_check CHECK (held >= 0),
  CONSTRAINT ticket_types_sold_check CHECK (sold >= 0),
  CONSTRAINT ticket_types_stock_check CHECK (held + sold <= quantity)
);
CREATE INDEX ticket_types_event_seq_idx ON ticket_types (event_id, seq);

-- Orders

CREATE TABLE orders (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq         bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  user_id     uuid NOT NULL REFERENCES users (id),
  event_id    uuid NOT NULL REFERENCES events (id),
  -- Copied from the event so the org order list and tenancy checks need no join.
  org_id      uuid NOT NULL REFERENCES orgs (id),
  status      text NOT NULL,
  total_cents bigint NOT NULL,
  -- End of the stock hold. Null for an order that was created paid (total 0).
  expires_at  timestamptz(0),
  card_last4  text,
  -- 'checkout' for a buyer's order, 'waitlist' for an automatic promotion.
  source      text NOT NULL DEFAULT 'checkout',
  paid_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orders_status_check CHECK (status IN ('pending', 'paid', 'cancelled', 'expired', 'partially_refunded', 'refunded')),
  CONSTRAINT orders_total_check CHECK (total_cents >= 0),
  CONSTRAINT orders_pending_has_expiry CHECK (status <> 'pending' OR expires_at IS NOT NULL),
  CONSTRAINT orders_card_last4_check CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'),
  CONSTRAINT orders_source_check CHECK (source IN ('checkout', 'waitlist'))
);
CREATE INDEX orders_user_seq_idx ON orders (user_id, seq);
CREATE INDEX orders_org_seq_idx ON orders (org_id, seq);
CREATE INDEX orders_event_seq_idx ON orders (event_id, seq);
-- The expiry sweeper reads pending orders by hold end.
CREATE INDEX orders_pending_expiry_idx ON orders (expires_at) WHERE status = 'pending';

-- One row per ticket type on an order (lines for the same type are merged).
CREATE TABLE order_items (
  order_id         uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  ticket_type_id   uuid NOT NULL REFERENCES ticket_types (id),
  quantity         integer NOT NULL,
  unit_price_cents integer NOT NULL,
  PRIMARY KEY (order_id, ticket_type_id),
  CONSTRAINT order_items_quantity_check CHECK (quantity >= 1),
  CONSTRAINT order_items_price_check CHECK (unit_price_cents >= 0)
);
CREATE INDEX order_items_ticket_type_idx ON order_items (ticket_type_id);

-- Refunds (declared before tickets, which point at the refund that voided them).
CREATE TABLE refunds (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq          bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id       uuid NOT NULL REFERENCES orgs (id),
  order_id     uuid NOT NULL REFERENCES orders (id),
  amount_cents bigint NOT NULL,
  ticket_ids   uuid[] NOT NULL,
  -- 'refund' for the refund route, 'event_cancelled' for a cancellation.
  reason       text NOT NULL DEFAULT 'refund',
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT refunds_amount_check CHECK (amount_cents >= 0),
  CONSTRAINT refunds_reason_check CHECK (reason IN ('refund', 'event_cancelled'))
);
CREATE INDEX refunds_order_seq_idx ON refunds (order_id, seq);

-- Tickets. order_id is null for a complimentary ticket from a CSV import.
CREATE TABLE tickets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq            bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  order_id       uuid REFERENCES orders (id),
  event_id       uuid NOT NULL REFERENCES events (id),
  ticket_type_id uuid NOT NULL REFERENCES ticket_types (id),
  holder_email   text NOT NULL,
  holder_name    text NOT NULL DEFAULT '',
  code           text NOT NULL,
  status         text NOT NULL DEFAULT 'valid',
  -- The price paid for this ticket at order time. 0 for a comp.
  price_cents    integer NOT NULL,
  checked_in_at  timestamptz,
  voided_at      timestamptz,
  refund_id      uuid REFERENCES refunds (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tickets_status_check CHECK (status IN ('valid', 'void', 'checked_in')),
  CONSTRAINT tickets_price_check CHECK (price_cents >= 0),
  CONSTRAINT tickets_checked_in_has_time CHECK (status <> 'checked_in' OR checked_in_at IS NOT NULL),
  CONSTRAINT tickets_holder_email_lowercase CHECK (holder_email = lower(holder_email))
);
CREATE UNIQUE INDEX tickets_code_key ON tickets (code);
CREATE INDEX tickets_event_seq_idx ON tickets (event_id, seq);
CREATE INDEX tickets_order_seq_idx ON tickets (order_id, seq);
CREATE INDEX tickets_holder_seq_idx ON tickets (holder_email, seq);
CREATE INDEX tickets_ticket_type_idx ON tickets (ticket_type_id);

-- Idempotency keys, scoped per user and per operation ('order', 'refund').
-- The row is written in the same transaction as the work, so a failed
-- request leaves no key behind and a concurrent duplicate waits on the
-- primary key until the first request commits.
CREATE TABLE idempotency_keys (
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  operation       text NOT NULL,
  key             text NOT NULL,
  -- Hash of the route path and the normalised body.
  fingerprint     text NOT NULL,
  response_status integer,
  response_body   jsonb,
  resource_id     uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, operation, key),
  CONSTRAINT idempotency_keys_key_length CHECK (char_length(key) BETWEEN 1 AND 255)
);
CREATE INDEX idempotency_keys_created_idx ON idempotency_keys (created_at);

-- Ledger: append-only, enforced below by triggers.
CREATE TABLE ledger_entries (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq          bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id       uuid NOT NULL REFERENCES orgs (id),
  order_id     uuid NOT NULL REFERENCES orders (id),
  refund_id    uuid REFERENCES refunds (id),
  type         text NOT NULL,
  amount_cents bigint NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_entries_type_check CHECK (type IN ('payment', 'refund')),
  CONSTRAINT ledger_entries_amount_check CHECK (amount_cents >= 0),
  CONSTRAINT ledger_entries_payment_positive CHECK (type <> 'payment' OR amount_cents > 0),
  CONSTRAINT ledger_entries_refund_link CHECK ((type = 'refund') = (refund_id IS NOT NULL))
);
CREATE INDEX ledger_entries_org_seq_idx ON ledger_entries (org_id, seq);
-- Lets the whole-org summary be answered from the index alone.
CREATE INDEX ledger_entries_org_type_idx ON ledger_entries (org_id, type) INCLUDE (amount_cents);
-- An order is charged at most once, and each refund has exactly one entry.
CREATE UNIQUE INDEX ledger_entries_one_payment_per_order ON ledger_entries (order_id) WHERE type = 'payment';
CREATE UNIQUE INDEX ledger_entries_one_entry_per_refund ON ledger_entries (refund_id) WHERE type = 'refund';

CREATE FUNCTION ledger_entries_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger_entries is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER ledger_entries_no_update_or_delete
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_entries_append_only();

CREATE TRIGGER ledger_entries_no_truncate
  BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_entries_append_only();

-- Waitlist. A row is deleted when the user leaves or is promoted, so the
-- position of an entry is the number of rows for its ticket type with a
-- seq at or below its own.
CREATE TABLE waitlist_entries (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq            bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  ticket_type_id uuid NOT NULL REFERENCES ticket_types (id),
  event_id       uuid NOT NULL REFERENCES events (id),
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX waitlist_entries_type_user_key ON waitlist_entries (ticket_type_id, user_id);
CREATE INDEX waitlist_entries_type_seq_idx ON waitlist_entries (ticket_type_id, seq);
CREATE INDEX waitlist_entries_event_idx ON waitlist_entries (event_id);

-- Webhooks

CREATE TABLE webhooks (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq        bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id     uuid NOT NULL REFERENCES orgs (id),
  url        text NOT NULL,
  events     text[] NOT NULL,
  secret     text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT webhooks_events_check CHECK (
    cardinality(events) >= 1
    AND events <@ ARRAY['order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled']
  )
);
CREATE INDEX webhooks_org_seq_idx ON webhooks (org_id, seq);

-- The outbox: one row per triggering action, written in the action's transaction.
CREATE TABLE webhook_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq        bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id     uuid NOT NULL REFERENCES orgs (id),
  type       text NOT NULL,
  -- The "data" object of the delivery body. Never holds a ticket code.
  payload    jsonb NOT NULL,
  created_at timestamptz(0) NOT NULL DEFAULT now(),
  CONSTRAINT webhook_events_type_check CHECK (
    type IN ('order.paid', 'order.refunded', 'ticket.checked_in', 'waitlist.promoted', 'event.cancelled')
  )
);
CREATE INDEX webhook_events_org_seq_idx ON webhook_events (org_id, seq);

-- One logical delivery per event and subscribed webhook, written with the event.
CREATE TABLE webhook_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq             bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  event_id        uuid NOT NULL REFERENCES webhook_events (id) ON DELETE CASCADE,
  webhook_id      uuid NOT NULL REFERENCES webhooks (id) ON DELETE CASCADE,
  -- pending: more attempts to come. delivered: got a 2xx. failed: five attempts used.
  status          text NOT NULL DEFAULT 'pending',
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  -- Set while a worker is sending; a crashed worker's claim lapses at this time.
  locked_until    timestamptz,
  completed_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT webhook_deliveries_status_check CHECK (status IN ('pending', 'delivered', 'failed')),
  CONSTRAINT webhook_deliveries_attempts_check CHECK (attempts BETWEEN 0 AND 5)
);
CREATE UNIQUE INDEX webhook_deliveries_event_webhook_key ON webhook_deliveries (event_id, webhook_id);
CREATE INDEX webhook_deliveries_due_idx ON webhook_deliveries (next_attempt_at) WHERE status = 'pending';
CREATE INDEX webhook_deliveries_webhook_idx ON webhook_deliveries (webhook_id);

-- One row per HTTP attempt, listed by GET .../webhooks/{id}/deliveries.
CREATE TABLE webhook_delivery_attempts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq         bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  delivery_id uuid NOT NULL REFERENCES webhook_deliveries (id) ON DELETE CASCADE,
  webhook_id  uuid NOT NULL REFERENCES webhooks (id) ON DELETE CASCADE,
  event_id    uuid NOT NULL,
  event_type  text NOT NULL,
  attempt     integer NOT NULL,
  -- Null when there was no HTTP response (timeout, refused, blocked address).
  status_code integer,
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT webhook_delivery_attempts_attempt_check CHECK (attempt BETWEEN 1 AND 5)
);
CREATE UNIQUE INDEX webhook_delivery_attempts_delivery_attempt_key ON webhook_delivery_attempts (delivery_id, attempt);
CREATE INDEX webhook_delivery_attempts_webhook_seq_idx ON webhook_delivery_attempts (webhook_id, seq);
