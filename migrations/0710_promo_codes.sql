-- Addendum B, part 1: promo codes. A code belongs to one event and takes a
-- percentage or an amount off each ticket of the ticket types it covers.
-- Nothing that exists changes: an order made without a code never reads or
-- writes these tables.
--
-- The API's database role gets its privileges on the new tables from the
-- migrate service, which grants them again after every migration run.

CREATE TABLE promo_codes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq             bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  event_id        uuid NOT NULL REFERENCES events (id),
  -- Stored in upper case (the CHECK refuses anything else), so the unique
  -- constraint below is unique without regard to case.
  code            text NOT NULL,
  discount_type   text NOT NULL,
  discount_value  bigint NOT NULL,
  max_redemptions bigint,
  -- The ticket types the code discounts. Empty means every ticket type of the event.
  ticket_type_ids uuid[] NOT NULL DEFAULT '{}',
  starts_at       timestamptz,
  ends_at         timestamptz,
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT promo_codes_event_code_key UNIQUE (event_id, code),
  CONSTRAINT promo_codes_code_check CHECK (code ~ '^[A-Z0-9-]{4,32}$'),
  CONSTRAINT promo_codes_type_check CHECK (discount_type IN ('percent', 'amount')),
  CONSTRAINT promo_codes_value_check CHECK (discount_value >= 1 AND (discount_type <> 'percent' OR discount_value <= 100)),
  CONSTRAINT promo_codes_max_check CHECK (max_redemptions IS NULL OR max_redemptions >= 1),
  CONSTRAINT promo_codes_window_check CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at)
);
CREATE INDEX promo_codes_event_seq_idx ON promo_codes (event_id, seq);

-- One row per order that used a code. The row is live from the moment the
-- order is created. It is released (released_at set) when the order expires
-- or is cancelled before it is paid, in the transaction that changes the
-- order's status. A refund never releases it.
--
-- The two rules that must hold under any number of simultaneous orders:
--   once per user   the partial unique index below: a user has at most one
--                   live redemption of a code
--   the maximum     a redemption is only inserted by a transaction that holds
--                   the code's row lock (FOR UPDATE) and counts the live rows
--                   after taking it; the count of live rows is the code's
--                   `redemptions`, so it cannot drift or go below zero
CREATE TABLE promo_redemptions (
  order_id      uuid PRIMARY KEY REFERENCES orders (id) ON DELETE CASCADE,
  promo_code_id uuid NOT NULL REFERENCES promo_codes (id),
  user_id       uuid NOT NULL REFERENCES users (id),
  released_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX promo_redemptions_one_live_per_user
  ON promo_redemptions (promo_code_id, user_id)
  WHERE released_at IS NULL;
