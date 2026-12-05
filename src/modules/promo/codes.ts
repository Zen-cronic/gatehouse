import { validationError } from '../../http/errors';
import { v } from '../../http/validate';
import { toIso, toIsoRequired } from '../../shared/time';

// Promo codes (Addendum B, part 1): the row, the response shape, the input
// schemas and the one definition of a code's `redemptions` count.

export type DiscountType = 'percent' | 'amount';

export interface PromoCodeRow {
  id: string;
  seq: number;
  event_id: string;
  /** Upper case. */
  code: string;
  discount_type: DiscountType;
  discount_value: number;
  max_redemptions: number | null;
  /** Empty means every ticket type of the event. */
  ticket_type_ids: string[];
  starts_at: Date | null;
  ends_at: Date | null;
  active: boolean;
  created_at: Date;
}

export type PromoCodeWithCount = PromoCodeRow & { redemptions: number };

/** 4 to 32 ASCII letters, digits and hyphens (B10: nothing is trimmed). */
export const PROMO_CODE_PATTERN = /^[A-Za-z0-9-]{4,32}$/;

/**
 * A code's `redemptions`: its live redemption rows. A redemption whose
 * pending order has passed its hold is not counted, because that order is
 * expired for every request from that moment (D29), whether or not the
 * sweeper has reached it yet. Those are few, and they are found from the
 * small index on pending orders by hold end, so the count does not read an
 * order row for every redemption. `c` is the alias of the promo_codes row.
 */
export const LIVE_REDEMPTIONS_SQL = `(
  (SELECT count(*) FROM promo_redemptions r WHERE r.promo_code_id = c.id AND r.released_at IS NULL)
  - (SELECT count(*)
       FROM orders o
       JOIN promo_redemptions r ON r.order_id = o.id
      WHERE o.status = 'pending' AND o.expires_at <= statement_timestamp()
        AND r.promo_code_id = c.id AND r.released_at IS NULL)
)::int`;

export const PROMO_COLUMNS = `c.id, c.seq, c.event_id, c.code, c.discount_type, c.discount_value, c.max_redemptions,
  c.ticket_type_ids, c.starts_at, c.ends_at, c.active, c.created_at`;

export const PROMO_SELECT = `${PROMO_COLUMNS}, ${LIVE_REDEMPTIONS_SQL} AS redemptions`;

export function serializePromoCode(row: PromoCodeWithCount) {
  return {
    id: row.id,
    event_id: row.event_id,
    code: row.code,
    discount_type: row.discount_type,
    discount_value: row.discount_value,
    max_redemptions: row.max_redemptions,
    ticket_type_ids: row.ticket_type_ids,
    starts_at: toIso(row.starts_at),
    ends_at: toIso(row.ends_at),
    active: row.active,
    redemptions: row.redemptions,
    created_at: toIsoRequired(row.created_at),
  };
}

const maxRedemptions = v.nullable(v.int({ min: 1, max: Number.MAX_SAFE_INTEGER }));
const windowTime = v.nullable(v.timestamp());

/**
 * No real limit on the list: the request body limit (1 MiB) allows fewer
 * ids than this. Repeats are dropped before anything is counted or stored.
 */
const MAX_TICKET_TYPES = 30_000;

export const createPromoBody = v.object({
  code: v.string({ min: 4, max: 32, pattern: PROMO_CODE_PATTERN, patternHint: 'must be 4 to 32 letters, digits and hyphens' }),
  discount_type: v.oneOf(['percent', 'amount'] as const),
  // The upper bound for `percent` (100) is checked with the type, below.
  discount_value: v.int({ min: 1, max: Number.MAX_SAFE_INTEGER }),
  max_redemptions: v.optional(maxRedemptions, null),
  ticket_type_ids: v.optional(v.array(v.uuid(), { max: MAX_TICKET_TYPES }), []),
  starts_at: v.optional(windowTime, null),
  ends_at: v.optional(windowTime, null),
  active: v.optional(v.boolean(), true),
});

/** Only these three can change. `v.object` is strict, so any other field is a 400. */
export const updatePromoBody = v.object({
  max_redemptions: v.optional(maxRedemptions),
  ends_at: v.optional(windowTime),
  active: v.optional(v.boolean()),
});

/** `percent` takes 1 to 100. */
export function checkDiscountValue(type: DiscountType, value: number): void {
  if (type === 'percent' && value > 100) throw validationError('discount_value must be between 1 and 100 for percent');
}

/** When both are set, `ends_at` must be after `starts_at`. */
export function checkPromoWindow(startsAt: Date | null, endsAt: Date | null): void {
  if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) {
    throw validationError('ends_at must be after starts_at');
  }
}
