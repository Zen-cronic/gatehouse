const isQuantity = (value) => Number.isSafeInteger(value) && value >= 1 && value <= 1000;
const isId = (value) => typeof value === 'string' && /^[\w-]{1,255}$/.test(value);
const invalid = () =>
  Object.assign(new Error('validation_error'), { code: 'validation_error', status: 400 });
export function normalizeAttempt(value) {
  if (
    !value ||
    !isId(value.key) ||
    value.key.length > 100 ||
    !Array.isArray(value.items) ||
    !value.items.length ||
    value.items.length > 100
  )
    throw invalid();
  const items = value.items.map((item) => {
    if (!item || !isId(item.ticket_type_id) || !isQuantity(item.quantity)) throw invalid();
    return { ticket_type_id: item.ticket_type_id, quantity: item.quantity };
  });
  return { key: value.key, items };
}
export function countTickets(items) {
  if (!Array.isArray(items) || !items.every((item) => item && isQuantity(item.quantity)))
    throw invalid();
  const count = items.reduce((n, i) => n + i.quantity, 0);
  if (!Number.isSafeInteger(count)) throw invalid();
  return count;
}
export function salesOpen(type, event, now = Date.now()) {
  return (
    Date.parse(event.starts_at) > now &&
    !(Date.parse(type.sales_start) > now || Date.parse(type.sales_end) <= now)
  );
}
export function available(type, event, now = Date.now()) {
  if (!salesOpen(type, event, now)) return 0;
  return Math.max(0, Math.min(type.remaining, type.max_per_order));
}
export function availablePrices(event, now = Date.now()) {
  return [
    ...new Set(event.types.filter((t) => available(t, event, now) > 0).map((t) => t.price_cents)),
  ].sort((a, b) => a - b);
}
export function expired(order, now = Date.now()) {
  return order?.status === 'pending' && Date.parse(order.expires_at) <= now;
}
const draftKey = (eventId) => 'gatehouse.reservation.' + eventId;
export function readDraft(storage, eventId) {
  const raw = storage.getItem(draftKey(eventId));
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    return { ...normalizeAttempt(value), guest: value.guest };
  } catch {
    storage.removeItem(draftKey(eventId));
    return null;
  }
}
export function saveDraft(storage, eventId, attempt) {
  storage.setItem(
    draftKey(eventId),
    JSON.stringify({ ...normalizeAttempt(attempt), guest: attempt.guest }),
  );
}
export function clearDraft(storage, eventId) {
  storage.removeItem(draftKey(eventId));
}
export function clearAllDrafts(storage) {
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  keys
    .filter((key) => key?.startsWith('gatehouse.reservation.'))
    .forEach((key) => storage.removeItem(key));
}
