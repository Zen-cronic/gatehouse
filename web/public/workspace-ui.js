export const h = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export const money = (cents) =>
  new Intl.NumberFormat('en-CA', {
    style: 'currency',
    currency: 'CAD',
    minimumFractionDigits: 2,
  }).format((Number(cents) || 0) / 100);
export const when = (value, zone = 'America/Toronto') =>
  value && Number.isFinite(Date.parse(value))
    ? new Intl.DateTimeFormat('en-CA', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: zone,
      }).format(new Date(value))
    : '—';
const statusLabels = {
  paid: 'Paid',
  pending: 'On hold',
  expired: 'Expired',
  valid: 'Booked',
  checked_in: 'Checked in',
  void: 'Void',
  partially_refunded: 'Partly refunded',
  refunded: 'Refunded',
  cancelled: 'Cancelled',
  draft: 'Draft',
  published: 'Published',
  owner: 'Owner',
  staff: 'Staff',
  lead: 'Team lead',
  member: 'Member',
};
export const label = (value) => statusLabels[value] || value || '—';
export const tag = (value) => '<span class="desk-status">' + h(label(value)) + '</span>';
export const button = (text, secondary = false) =>
  '<button type="submit" class="button' +
  (secondary ? ' secondary' : '') +
  '">' +
  h(text) +
  '</button>';
export const link = (text, href, secondary = false) =>
  '<a class="button' +
  (secondary ? ' secondary' : '') +
  '" href="' +
  h(href) +
  '">' +
  h(text) +
  '</a>';
export const field = (text, name, o = {}) => {
  const attrs =
    ' name="' +
    h(name) +
    '"' +
    (o.required ? ' required' : '') +
    (o.min !== undefined ? ' min="' + h(o.min) + '"' : '') +
    (o.max !== undefined ? ' max="' + h(o.max) + '"' : '') +
    (o.step ? ' step="' + h(o.step) + '"' : '') +
    (o.minlength ? ' minlength="' + h(o.minlength) + '"' : '') +
    (o.maxlength ? ' maxlength="' + h(o.maxlength) + '"' : '') +
    (o.accept ? ' accept="' + h(o.accept) + '"' : '') +
    (o.autocomplete ? ' autocomplete="' + h(o.autocomplete) + '"' : '');
  let input;
  if (o.type === 'select')
    input =
      '<select' +
      attrs +
      '>' +
      o.options
        .map(
          ([v, t]) =>
            '<option value="' +
            h(v) +
            '"' +
            (String(v) === String(o.value ?? '') ? ' selected' : '') +
            '>' +
            h(t) +
            '</option>',
        )
        .join('') +
      '</select>';
  else if (o.type === 'textarea')
    input = '<textarea rows="4"' + attrs + '>' + h(o.value) + '</textarea>';
  else
    input =
      '<input type="' +
      h(o.type || 'text') +
      '"' +
      attrs +
      (o.type === 'file' || o.type === 'password' ? '' : ' value="' + h(o.value) + '"') +
      '>';
  return (
    '<label class="desk-field"><span>' +
    h(text) +
    '</span>' +
    input +
    (o.help ? '<small>' + h(o.help) + '</small>' : '') +
    '</label>'
  );
};
export const form = (action, body) =>
  '<form data-work-form="' + h(action) + '" class="desk-form">' + body + '</form>';
export const hidden = (name, value) =>
  '<input type="hidden" name="' + h(name) + '" value="' + h(value) + '">';
export const panel = (title, body) =>
  '<section class="desk-panel">' + (title ? '<h2>' + h(title) + '</h2>' : '') + body + '</section>';
export const notice = (text) => '<p class="desk-notice">' + h(text) + '</p>';
export const empty = (title, text) =>
  '<div class="desk-empty"><h3>' + h(title) + '</h3><p>' + h(text) + '</p></div>';
export const head = (title, description = '', actions = '') =>
  '<div class="desk-head"><div><h1>' +
  h(title) +
  '</h1>' +
  (description ? '<p>' + h(description) + '</p>' : '') +
  '</div>' +
  actions +
  '</div>';
export const row = (title, description, aside = '', href) =>
  '<' +
  (href ? 'a href="' + h(href) + '"' : 'div') +
  ' class="desk-row"><div class="desk-copy"><strong>' +
  h(title) +
  '</strong><small>' +
  h(description) +
  '</small></div>' +
  aside +
  '</' +
  (href ? 'a' : 'div') +
  '>';
export const localId = (v) => encodeURIComponent(v);
import { catalog } from './catalog.js';
export function cover(e, fallback = false) {
  const original = catalog.find((x) => x.title === e.title)?.art;
  const url = e.cover_url
    ? '/local/api/events/' + localId(e.id) + '/cover'
    : original
      ? '/posters/' + original + '.webp'
      : '';
  return url
    ? '<img class="desk-cover" src="' + h(url) + '" alt="" loading="lazy">'
    : fallback
      ? '<span class="desk-cover desk-cover-blank" aria-hidden="true"></span>'
      : '';
}
export const values = (formEl) => Object.fromEntries(new FormData(formEl));
export const humanError = (e) =>
  ({
    invalid_local_time: 'That time falls inside a daylight-saving change. Choose another time.',
    no_ticket_types: 'Create a ticket type before publishing this event.',
    last_owner: 'The organization needs at least one owner.',
    already_member: 'This person already belongs here.',
    email_taken: 'An account already uses this email.',
    slug_taken: 'Choose a different organization address.',
    unauthenticated: 'Sign in again, or check your email and password.',
    forbidden: 'Your role does not allow this action.',
    not_found: 'This item is unavailable to this account.',
    sold_out: 'There are too few tickets available for this request.',
    not_sold_out: 'Tickets are available. Return to the event to book.',
    already_on_waitlist: 'You already have a place on this waitlist.',
    already_checked_in: 'This ticket has already been checked in.',
    ticket_void: 'This ticket is void and cannot be used.',
    ticket_checked_in: 'A checked-in ticket cannot be refunded.',
    already_refunded: 'This ticket has already been refunded.',
    quantity_below_sold: 'Capacity must cover the tickets already sold or held.',
    event_cancelled: 'The event has been cancelled.',
    validation_error: 'Check the information in the form and try again.',
    payload_too_large: 'The file is too large for this upload.',
    unsupported_media_type: 'Choose a PNG or JPEG cover image.',
    rate_limited: 'Please wait a moment before trying again.',
    team_cycle: 'A team cannot be inside one of its own teams.',
    team_too_deep: 'Teams can be nested up to five levels.',
    team_not_empty: 'Move this team’s events and child teams before deleting it.',
    invalid_order_state: 'The order changed. Refresh its details before continuing.',
    invalid_card: 'Choose one of the available test payment outcomes.',
  })[e.code] ||
  e.publicMessage ||
  'The service could not complete this request. Try again.';
