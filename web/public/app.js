import {
  available as allowed,
  salesOpen,
  availablePrices,
  countTickets,
  expired,
  readDraft,
  saveDraft,
  clearDraft,
  clearAllDrafts,
} from './booking.js';
import { catalog } from './catalog.js';
import { drawArt } from './art.js';
const main = document.querySelector('main');
const readLook = () =>
  new URLSearchParams(location.search).get('look') === 'calendar' ? 'calendar' : 'poster';
let look = readLook();
document.body.dataset.look = look;
let generation = 0,
  selected = 'All',
  listings = [],
  menuEvent = null,
  quantities = {},
  inFlight = false,
  deadlineTimer = null,
  currentOrder = null,
  recovered = null;
const meta = new Map(catalog.map((row) => [row.title, row]));
const errText = {
  validation_error: 'Gatehouse could not read this booking. Refresh the page and try again.',
  sold_out: 'Those tickets just sold out. Choose another ticket or event.',
  sales_closed: 'Ticket sales have closed for this event.',
  max_per_order_exceeded: 'Choose fewer tickets for this order.',
  invalid_order_state: 'This reservation has changed. Refresh to see its current status.',
  payment_declined:
    'The test payment was declined. Your tickets stay on hold until the time shown.',
  not_found: 'This event or reservation is no longer available.',
  unauthenticated:
    'Your browser session has expired. Start a new session to reserve tickets again.',
  session_changed:
    'This reservation belongs to an earlier browser session. Open My tickets to check the current session.',
  rate_limited: 'There have been too many requests. Wait a moment and try again.',
  unavailable: 'Gatehouse could not reach the ticket service. Try again.',
};
function esc(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}
const money = (n) =>
  n === 0
    ? 'Free'
    : new Intl.NumberFormat('en-CA', {
        style: 'currency',
        currency: 'CAD',
        minimumFractionDigits: n % 100 === 0 ? 0 : 2,
      }).format(n / 100);
const date = (e, options) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: e.timezone || 'America/Toronto',
    ...options,
  }).format(new Date(e.starts_at));
const day = (e) => date(e, { weekday: 'short', month: 'short', day: 'numeric' });
const time = (e) => date(e, { hour: 'numeric', minute: '2-digit' });
const metaFor = (e) => meta.get(e.title) || {};
const venue = (e) => metaFor(e).venue || 'Venue to be announced';
const place = (e) => [venue(e), metaFor(e).area].filter(Boolean).join(', ');
function poster(event) {
  const art = metaFor(event).art;
  const image = event.cover_url
    ? '<img src="/local/api/events/' +
      encodeURIComponent(event.id) +
      '/cover" alt="" decoding="async">'
    : art
      ? '<img src="/posters/' + art + '.webp" alt="" decoding="async" width="1152" height="768">'
      : '';
  return (
    '<span class="poster" data-cover="' +
    (art || 'unlisted') +
    '" aria-hidden="true"><canvas data-art="' +
    (art || 'paper') +
    '"></canvas>' +
    image +
    '</span>'
  );
}
const linkEvent = (e) => '#/event/' + encodeURIComponent(e.id);
const loading = (label) => '<p class="loading" role="status">' + esc(label) + '</p>';
const areaIcon =
  '<svg width="15" height="17" viewBox="0 0 20 22" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M17 8.5C17 14 10 20 10 20S3 14 3 8.5a7 7 0 1 1 14 0Z"/><circle cx="10" cy="8.5" r="2.4"/></svg>';
const route = () => location.hash.slice(1) || '/';
let sessionPromise;
async function req(path, options = {}) {
  const response = await fetch('/local/' + path, options);
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401) sessionPromise = null;
    throw Object.assign(new Error(result.error), { code: result.error, status: response.status });
  }
  return result;
}
const post = (path, body) =>
  req(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
function session(restart = false) {
  if (!sessionPromise) {
    const start = async () => {
      const result = await post('session', {
        expectExisting: localStorage.getItem('gatehouse.browser') === 'known',
        restart,
      });
      localStorage.setItem('gatehouse.browser', 'known');
      return result;
    };
    sessionPromise = (
      navigator.locks ? navigator.locks.request('gatehouse-session', start) : start()
    ).catch((err) => {
      sessionPromise = null;
      throw err;
    });
  }
  return sessionPromise;
}
function render(html) {
  main.innerHTML = html;
  document.body.dataset.cover = main.querySelector('[data-cover]')?.dataset.cover || 'record';
  document.body.dataset.surface = main.querySelector('.feature,.calendar-index,.event-index')
    ? 'discover'
    : 'booking';
  main.removeAttribute('aria-busy');
  void drawArt();
}
function errMsg(err) {
  return errText[err?.code] || errText.unavailable;
}
function showError(err) {
  if (err.code === 'unauthenticated') {
    render(
      '<section class="message"><h1>Your session has expired</h1><p>' +
        esc(errMsg(err)) +
        '</p><div class="actions"><button class="button" data-action="restart">Start new session</button><a class="button secondary" href="#/">Discover events</a></div></section>',
    );
    return;
  }
  render(
    '<section class="message"><h1>Couldn’t open this page</h1><p role="alert">' +
      esc(errMsg(err)) +
      '</p><div class="actions"><button class="button" data-action="retry">Try again</button><a class="button secondary" href="#/">Discover events</a></div></section>',
  );
}
function filters() {
  return (
    '<div class="filters" role="group" aria-label="Filter by category">' +
    ['All', 'Music', 'Print', 'Film', 'Workshops']
      .map(
        (k) =>
          '<button type="button" class="filter" data-category="' +
          k +
          '" aria-pressed="' +
          (selected === k) +
          '">' +
          k +
          '</button>',
      )
      .join('') +
    '</div>'
  );
}
function displayPrice(e) {
  const prices = availablePrices(e);
  if (!prices.length) return 'Tickets unavailable';
  return prices.length > 1 ? 'From ' + money(prices[0]) : money(prices[0]);
}
function rows(events) {
  return events
    .map((e) => {
      const calendar = look === 'calendar';
      const price = '<span class="price">' + esc(displayPrice(e)) + '</span>';
      const dayLabel = calendar ? date(e, { weekday: 'short' }) : day(e);
      const dateBlock = calendar
        ? '<span class="daybox"><b>' +
          date(e, { day: 'numeric' }) +
          '</b><small>' +
          date(e, { month: 'short' }) +
          '</small></span>'
        : '';
      return (
        '<a class="listrow" href="' +
        linkEvent(e) +
        '">' +
        dateBlock +
        poster(e) +
        '<div class="rowcopy"><div class="date">' +
        esc(dayLabel) +
        ' at ' +
        esc(time(e)) +
        '</div><h3>' +
        esc(e.title) +
        '</h3><p class="venue">' +
        esc(venue(e)) +
        '</p>' +
        (calendar ? price : '') +
        '</div>' +
        (calendar ? '' : price) +
        '</a>'
      );
    })
    .join('');
}
async function getEvents() {
  const response = await req('events');
  const details = await Promise.all(
    response.events.map((e) =>
      req('events/' + encodeURIComponent(e.id)).catch((err) => {
        if (err.code === 'not_found') return null;
        throw err;
      }),
    ),
  );
  return details
    .filter(Boolean)
    .map((row) => ({ ...row.event, types: row.tickets }))
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}
function discover() {
  onDeadline(
    listings.flatMap((e) => [e.starts_at, ...e.types.flatMap((t) => [t.sales_start, t.sales_end])]),
    () => {
      if (route() === '/') discover();
    },
  );
  const matches = listings.filter((e) => selected === 'All' || metaFor(e).category === selected);
  const feature = look === 'poster' && selected === 'All' ? matches[0] : null;
  const remainder = feature ? matches.slice(1) : matches;
  const title = feature ? 'More events' : 'Upcoming events';
  const views =
    '<div class="view-switch" role="group" aria-label="Event layout">' +
    ['poster', 'calendar']
      .map(
        (mode) =>
          '<button type="button" data-look="' +
          mode +
          '" aria-pressed="' +
          (look === mode) +
          '">' +
          (mode === 'poster' ? 'Poster' : 'Calendar') +
          '</button>',
      )
      .join('') +
    '</div>';
  const head =
    '<div class="intro"><h1>Discover events</h1><div class="discovery-tools"><span class="location">' +
    areaIcon +
    'Toronto, ON</span>' +
    views +
    '</div></div>';
  const hero = feature
    ? '<article class="feature">' +
      poster(feature) +
      '<div class="feature-copy"><p class="date">' +
      esc(day(feature)) +
      ' at ' +
      esc(time(feature)) +
      '</p><h2>' +
      esc(feature.title) +
      '</h2><p class="venue">' +
      esc(place(feature)) +
      '</p><a class="button feature-button" href="' +
      linkEvent(feature) +
      '">View event</a><span class="feature-price">' +
      esc(displayPrice(feature)) +
      '</span></div></article>'
    : '';
  const reel =
    look === 'calendar' && selected === 'All' && matches.length
      ? '<div class="calendar-reel" role="group" aria-label="Browse event covers"><div class="film-frames">' +
        matches
          .slice(0, 4)
          .map(
            (e) =>
              '<a href="' +
              linkEvent(e) +
              '" aria-label="View ' +
              esc(e.title) +
              '">' +
              poster(e) +
              '</a>',
          )
          .join('') +
        '</div></div>'
      : '';
  render(
    '<div class="discovery-hero">' +
      head +
      reel +
      hero +
      '</div>' +
      '<section class="' +
      (look === 'calendar' ? 'calendar-index' : 'event-index') +
      '"><div class="list-head"><h2>' +
      title +
      '</h2>' +
      filters() +
      '</div>' +
      (remainder.length
        ? '<div class="event-rows">' + rows(remainder) + '</div>'
        : '<p class="empty">' +
          (feature ? 'More dates will appear here.' : 'There are no events in this category.') +
          '</p>') +
      '</section>',
  );
}
function onDeadline(dates, callback) {
  clearTimeout(deadlineTimer);
  const now = Date.now(),
    next = dates
      .map((d) => Date.parse(d))
      .filter((n) => n > now)
      .sort((a, b) => a - b)[0];
  if (next) deadlineTimer = setTimeout(callback, Math.min(next - now + 10, 2147483647));
}
const paymentKey = (id) => 'gatehouse.payment.' + id;
const paymentUncertain = (id) => sessionStorage.getItem(paymentKey(id)) === 'checking';
let paymentChecks = 0;
function optionalEvent(id) {
  return req('events/' + encodeURIComponent(id)).catch(() => null);
}
const back = '<div class="subhead"><a class="back" href="#/">All events</a></div>';
function selectionQuote(types) {
  const total = types.reduce((sum, t) => sum + t.price_cents * (quantities[t.id] || 0), 0);
  const count = Object.values(quantities).reduce((n, q) => n + q, 0);
  return {
    total,
    count,
    action: recovered ? 'Check my reservation' : total ? 'Reserve tickets' : 'Get tickets',
  };
}
function detail() {
  const e = menuEvent.event,
    types = menuEvent.tickets;
  if (!recovered)
    for (const t of types) quantities[t.id] = Math.min(quantities[t.id] || 0, allowed(t, e));
  onDeadline([e.starts_at, ...types.flatMap((t) => [t.sales_start, t.sales_end])], () => {
    if (!inFlight) detail();
  });
  const lines = types
    .map((t) => {
      const qty = quantities[t.id] || 0,
        max = allowed(t, e);
      const label = max ? '' : t.remaining === 0 ? 'Sold out' : 'Sales closed';
      return (
        '<div class="quantity"><div><strong>' +
        esc(t.name) +
        '</strong><small>' +
        esc(money(t.price_cents)) +
        (label ? ', ' + label : '') +
        '</small>' +
        (t.remaining === 0 && salesOpen(t, e)
          ? '<a class="desk-back" href="#/queue/' +
            encodeURIComponent(e.id) +
            '/' +
            encodeURIComponent(t.id) +
            '">Ticket waitlist</a>'
          : '') +
        '</div><div class="stepper"><button type="button" data-qty="-1" data-type="' +
        esc(t.id) +
        '" aria-label="Remove one ' +
        esc(t.name) +
        ' ticket" ' +
        (qty && !recovered ? '' : 'disabled') +
        '>−</button><output aria-label="Quantity">' +
        qty +
        '</output><button type="button" data-qty="1" data-type="' +
        esc(t.id) +
        '" aria-label="Add one ' +
        esc(t.name) +
        ' ticket" ' +
        (qty < max && !recovered ? '' : 'disabled') +
        '>+</button></div></div>'
      );
    })
    .join('');
  const { total, count, action } = selectionQuote(types);
  render(
    back +
      '<article class="detail">' +
      poster(e) +
      '<div class="details"><p class="date">' +
      esc(day(e)) +
      ' at ' +
      esc(time(e)) +
      '</p><h1>' +
      esc(e.title) +
      '</h1><p class="venue">' +
      esc(place(e)) +
      '</p><h2>Choose tickets</h2>' +
      lines +
      '<div class="total" role="status" aria-live="polite" aria-atomic="true"><span>Total (CAD)</span><span data-total>' +
      esc(money(total)) +
      '</span></div><button class="button" data-action="reserve" ' +
      (count ? '' : 'disabled') +
      '>' +
      action +
      '</button><div id="feedback" aria-live="polite"></div><h2>About the event</h2><p>' +
      esc(e.description) +
      '</p></div></article>',
  );
}
const statusText = {
  pending: 'Reserved',
  paid: 'Paid',
  cancelled: 'Cancelled',
  expired: 'Expired',
  partially_refunded: 'Partially refunded',
  refunded: 'Refunded',
  valid: 'Booked',
  checked_in: 'Checked in',
  void: 'Void',
};
function checkout(order, event) {
  const checking = paymentUncertain(order.id);
  const pending = order.status === 'pending';
  const eventTitle = event?.title || 'Event';
  const heading = pending
    ? checking
      ? 'Checking your payment'
      : 'Confirm your booking'
    : order.status === 'paid'
      ? 'Your tickets are ready'
      : 'Reservation ' + (statusText[order.status] || order.status).toLowerCase();
  const qty = countTickets(order.items);
  if (order.status === 'paid')
    return (
      back +
      '<section class="checkout issued"><h1>Your tickets are ready</h1><div class="ticket-slip"><div class="ticket-art">' +
      (event ? poster(event) : '') +
      '</div><div class="ticket-main"><p class="date">' +
      (event ? esc(day(event)) + ' at ' + esc(time(event)) : 'Booked event') +
      '</p><h2>' +
      esc(eventTitle) +
      '</h2><p>' +
      esc(event ? place(event) : '') +
      '</p></div><div class="ticket-stub"><span>Admit</span><strong>' +
      qty +
      '</strong></div></div><div class="receipt-bottom"><span>Total (CAD) <strong>' +
      esc(money(order.total_cents)) +
      '</strong></span><a class="button" href="#/tickets">View my tickets</a></div><button class="button secondary" type="button" data-show-codes aria-expanded="false" aria-controls="admission-codes">Show entry codes</button><div id="admission-codes" aria-live="polite"></div></section>'
    );
  const expires = pending
    ? new Intl.DateTimeFormat('en-CA', {
        timeZone: event?.timezone || 'America/Toronto',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      }).format(new Date(order.expires_at))
    : '';
  return (
    back +
    '<section class="checkout"><h1>' +
    esc(heading) +
    '</h1>' +
    (pending ? '<p>Your tickets are held until ' + esc(expires) + '.</p>' : '') +
    '<div class="summary">' +
    (event ? poster(event) : '') +
    '<div><h2>' +
    esc(eventTitle) +
    '</h2><small>' +
    (event ? esc(day(event)) + ' at ' + esc(time(event)) + '<br>' : '') +
    qty +
    ' ' +
    (qty === 1 ? 'ticket' : 'tickets') +
    '</small></div></div><div class="total"><span>Total (CAD)</span><span>' +
    money(order.total_cents) +
    '</span></div>' +
    (pending && checking
      ? '<p role="status">Your payment result has not arrived. Check again to see whether your tickets were issued.</p><div class="actions"><button class="button" data-action="refreshPayment">Check payment status</button><a href="#/tickets" class="button secondary">My tickets</a></div>'
      : pending
        ? '<p class="note">This uses a test payment. No money will be charged.</p><div class="actions"><button class="button" data-action="pay">Confirm test payment</button><button class="button secondary" data-action="cancel">Cancel reservation</button></div>'
        : '<a class="button" href="#/tickets">View my tickets</a>') +
    '<div id="feedback" aria-live="polite"></div></section>'
  );
}
function wallet(data) {
  const byId = new Map(listings.map((e) => [e.id, e]));
  const grouped = new Map();
  data.tickets.forEach((t) => {
    const key = t.order_id + '|' + t.event_id + '|' + t.ticket_type_id + '|' + t.status;
    const item = grouped.get(key) || { ...t, count: 0 };
    item.count++;
    grouped.set(key, item);
  });
  const ownOrders = new Set(data.orders.map((o) => o.id));
  const pending = data.orders.filter((o) => o.status === 'pending');
  const items = [...grouped.values()]
    .map((t) => {
      const e = byId.get(t.event_id),
        name = e?.types.find((k) => k.id === t.ticket_type_id)?.name || 'Admission';
      return (
        '<article class="wallet-line">' +
        (e ? poster(e) : '') +
        '<div><p class="date">' +
        (e ? esc(day(e)) + ' at ' + esc(time(e)) : 'Event no longer listed') +
        '</p><h2>' +
        esc(e?.title || 'Unlisted event') +
        '</h2><p>' +
        t.count +
        ' × ' +
        esc(name) +
        '</p><span class="status">' +
        esc(statusText[t.status] || t.status) +
        '</span>' +
        (ownOrders.has(t.order_id)
          ? '<a class="button secondary booking-link" href="#/order/' +
            encodeURIComponent(t.order_id) +
            '">View booking</a>'
          : '') +
        '</div></article>'
      );
    })
    .join('');
  const holds = pending
    .map(
      (o) =>
        '<div class="wallet-line"><div><strong>' +
        esc(byId.get(o.event_id)?.title || 'Unlisted event') +
        '</strong><p>Held for payment</p></div><a class="button secondary price" href="#/order/' +
        encodeURIComponent(o.id) +
        '">View reservation</a></div>',
    )
    .join('');
  return (
    '<section class="wallet"><h1>My tickets</h1><p class="note">Bookings made in this browser appear here.</p>' +
    '<a class="desk-back" href="#/orders">View order history</a>' +
    (holds ? '<h2>Reservations</h2>' + holds : '') +
    (items
      ? (pending.length ? '<h2>Tickets</h2>' : '') + items
      : '<p class="empty">You haven’t booked any tickets yet.</p><a class="button" href="#/">Discover events</a>') +
    '</section>'
  );
}
async function navigate(focus = false) {
  clearTimeout(deadlineTimer);
  currentOrder = null;
  const gen = ++generation,
    path = route();
  main.setAttribute('aria-busy', 'true');
  main.innerHTML = loading('Loading…');
  document.querySelectorAll('[data-nav]').forEach((a) => {
    if (
      a.dataset.nav ===
      (path.startsWith('/host')
        ? 'host'
        : /^\/(login|signup|account)/.test(path)
          ? 'account'
          : /^\/(tickets|order)/.test(path)
            ? 'tickets'
            : 'events')
    )
      a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  try {
    if (/^\/(?:login|signup|account|orders|queue|host)(?:\/|$)/.test(path)) {
      const workspace = await import('./workspace.js');
      const page = await workspace.workspacePage(path, session);
      if (gen !== generation) return;
      render(page);
      document.body.dataset.surface = 'workspace';
      workspace.clearFlash();
    } else if (path === '/') {
      const events = await getEvents();
      if (gen !== generation) return;
      listings = events;
      discover();
    } else if (/^\/event\/[\w-]+$/.test(path)) {
      const result = await req('events/' + path.split('/')[2]);
      if (gen !== generation) return;
      menuEvent = result;
      quantities = {};
      const first = result.tickets.find((t) => allowed(t, result.event) > 0);
      if (first) quantities[first.id] = 1;
      recovered = readDraft(sessionStorage, result.event.id);
      if (recovered)
        quantities = Object.fromEntries(recovered.items.map((i) => [i.ticket_type_id, i.quantity]));
      detail();
    } else if (path === '/tickets') {
      await session();
      const data = await req('wallet');
      if (gen !== generation) return;
      render(wallet(data));
      const ids = [...new Set([...data.tickets, ...data.orders].map((item) => item.event_id))];
      const eventRows = await Promise.all(ids.map(optionalEvent));
      if (gen !== generation) return;
      const obtained = eventRows.filter(Boolean).map((x) => ({ ...x.event, types: x.tickets }));
      listings = [...new Map([...listings, ...obtained].map((e) => [e.id, e])).values()];
      render(wallet(data));
    } else if (/^\/order\/[\w-]+$/.test(path)) {
      await session();
      const { order } = await req('orders/' + path.split('/')[2]);
      if (gen !== generation) return;
      if (order.status !== 'pending') sessionStorage.removeItem(paymentKey(order.id));
      currentOrder = order;
      const cached = listings.find((e) => e.id === order.event_id);
      if (!expired(order)) render(checkout(order, cached));
      const result = await optionalEvent(order.event_id);
      if (gen !== generation) return;
      if (expired(order)) {
        render(
          '<section class="message"><h1>Your hold has ended</h1><p>Refresh to see the latest booking status.</p><button class="button" data-action="retry">Refresh booking</button></section>',
        );
      } else {
        render(checkout(order, result?.event || cached));
        if (order.status === 'pending') {
          const dates = [order.expires_at];
          if (paymentUncertain(order.id) && paymentChecks < 4) {
            paymentChecks++;
            dates.push(new Date(Date.now() + 1500 * paymentChecks).toISOString());
          }
          onDeadline(dates, () => {
            if (route() === path && !inFlight) void navigate();
          });
        }
      }
    } else {
      throw Object.assign(new Error(), { code: 'not_found' });
    }
  } catch (err) {
    if (gen !== generation) return;
    showError(err);
  }
  document.title = (main.querySelector('h1')?.textContent || 'Events') + ' | Gatehouse';
  if (focus) {
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  }
}
function feedback(text) {
  const el = document.querySelector('#feedback');
  if (el) {
    el.className = 'alert';
    el.textContent = text;
  }
}
main.addEventListener('click', async (ev) => {
  const button = ev.target.closest('button');
  if (!button || button.disabled || inFlight) return;
  if (button.hasAttribute('data-show-codes')) {
    const target=main.querySelector('#admission-codes');
    if(button.getAttribute('aria-expanded')==='true'){
      target.replaceChildren();button.setAttribute('aria-expanded','false');button.textContent='Show entry codes';return;
    }
    const orderId=currentOrder?.id;
    if(!orderId)return;
    button.disabled=true;
    try {
      const workspace=await import('./workspace.js');
      const tickets=(await workspace.list('me/tickets')).filter(t=>t.order_id===orderId && t.status==='valid' && t.code);
      if(!button.isConnected)return;
      target.innerHTML=tickets.length?tickets.map((t,i)=>'<p class="admission-code"><b>Ticket '+(i+1)+'</b><code>'+esc(t.code)+'</code></p>').join(''):'<p>No entry codes are available for this account.</p>';
      button.setAttribute('aria-expanded','true');button.textContent='Hide entry codes';
    } catch {if(button.isConnected)target.textContent='Entry codes could not load. Try again.';}
    finally{button.disabled=false;}
    return;
  }
  if (button.hasAttribute('data-look')) {
    const mode = button.dataset.look;
    if (look !== mode) {
      const url = new URL(location.href);
      url.searchParams.set('look', mode);
      history.pushState(null, '', url);
      look = mode;
      document.body.dataset.look = look;
      discover();
      main.querySelector('button[data-look="' + mode + '"]').focus({ preventScroll: true });
    }
    return;
  }
  if (button.hasAttribute('data-category')) {
    selected = button.dataset.category;
    discover();
    [...main.querySelectorAll('[data-category]')]
      .find((b) => b.dataset.category === selected)
      ?.focus({ preventScroll: true });
    return;
  }
  if (button.hasAttribute('data-qty')) {
    const type = menuEvent.tickets.find((t) => t.id === button.dataset.type);
    if (!type) return;
    quantities[type.id] = Math.max(
      0,
      Math.min(
        allowed(type, menuEvent.event),
        (quantities[type.id] || 0) + Number(button.dataset.qty),
      ),
    );
    const stepper = button.closest('.stepper');
    const quantity = quantities[type.id];
    stepper.querySelector('output').textContent = quantity;
    const remove = stepper.querySelector('[data-qty="-1"]');
    const add = stepper.querySelector('[data-qty="1"]');
    remove.disabled = !quantity;
    add.disabled = quantity >= allowed(type, menuEvent.event);
    const quote = selectionQuote(menuEvent.tickets);
    main.querySelector('[data-total]').textContent = money(quote.total);
    const reserve = main.querySelector('[data-action="reserve"]');
    reserve.textContent = quote.action;
    reserve.disabled = !quote.count;
    if (button.disabled) stepper.querySelector('button:enabled')?.focus({ preventScroll: true });
    return;
  }
  const act = button.dataset.action;
  if (act === 'restart') {
    button.disabled = true;
    try {
      sessionPromise = null;
      await session(true);
      clearAllDrafts(sessionStorage);
      if (route().startsWith('/order/')) location.hash = '/tickets';
      else await navigate(true);
    } catch (err) {
      showError(err);
    }
    return;
  }
  if (act === 'refreshPayment') {
    paymentChecks = 0;
    void navigate(true);
    return;
  }
  if (act === 'retry') {
    sessionPromise = null;
    void navigate(true);
    return;
  }
  if (!['reserve', 'cancel', 'pay'].includes(act)) return;
  const previous = route(),
    gen = generation;
  const unchanged = () => route() === previous && generation === gen;
  const bookingEvent = act === 'reserve' ? menuEvent : null;
  const exact = bookingEvent
    ? recovered || {
        key: crypto.randomUUID(),
        items: Object.entries(quantities)
          .filter(([, n]) => n > 0)
          .map(([ticket_type_id, quantity]) => ({ ticket_type_id, quantity })),
      }
    : null;
  const fromStorage = Boolean(recovered);
  const staleChoice = () =>
    !fromStorage &&
    bookingEvent &&
    !exact.items.every((i) => {
      const type = bookingEvent.tickets.find((t) => t.id === i.ticket_type_id);
      return type && i.quantity <= allowed(type, bookingEvent.event);
    });
  const order = currentOrder;
  inFlight = true;
  main.querySelectorAll('button').forEach((b) => {
    if (!b.disabled) {
      b.disabled = true;
      b.dataset.busy = 'true';
    }
  });
  try {
    if (act === 'pay' || act === 'cancel') clearTimeout(deadlineTimer);
    const identity = await session();
    if (!unchanged()) return;
    if (bookingEvent) {
      if (fromStorage && exact.guest !== identity.guest) {
        clearDraft(sessionStorage, bookingEvent.event.id);
        if (unchanged()) recovered = null;
        location.hash = '/tickets';
        return;
      }
      if (
        fromStorage &&
        !exact.items.every((i) => {
          const type = bookingEvent.tickets.find((t) => t.id === i.ticket_type_id);
          return type && salesOpen(type, bookingEvent.event);
        })
      ) {
        location.hash = '/tickets';
        return;
      }
      exact.guest = identity.guest;
      if (staleChoice()) {
        detail();
        feedback('Ticket availability has changed. Review your selection.');
        return;
      }
      saveDraft(sessionStorage, bookingEvent.event.id, exact);
      try {
        const data = await post('events/' + bookingEvent.event.id + '/orders', exact);
        clearDraft(sessionStorage, bookingEvent.event.id);
        if (unchanged()) location.hash = '/order/' + data.order.id;
      } catch (err) {
        if (err.code === 'session_changed') {
          clearDraft(sessionStorage, bookingEvent.event.id);
          if (unchanged()) recovered = null;
          sessionPromise = null;
          if (unchanged()) {
            feedback(errMsg(err));
            location.hash = '/tickets';
          }
          return;
        }
        const inventoryRejected = ['sold_out', 'sales_closed', 'max_per_order_exceeded'].includes(
          err.code,
        );
        if (inventoryRejected) {
          clearDraft(sessionStorage, bookingEvent.event.id);
          if (unchanged()) {
            recovered = null;
            const snapshot = await optionalEvent(bookingEvent.event.id);
            if (unchanged()) {
              if (snapshot) menuEvent = snapshot;
              detail();
              feedback(
                snapshot
                  ? 'Your selection is no longer available. Review the current tickets.'
                  : errMsg(err),
              );
            }
          }
          return;
        }
        const rejected =
          !fromStorage && ['validation_error', 'not_found', 'unauthenticated'].includes(err.code);
        if (rejected) {
          clearDraft(sessionStorage, bookingEvent.event.id);
          if (unchanged()) recovered = null;
        } else if (unchanged()) {
          recovered = exact;
          detail();
          feedback(
            err.code === 'rate_limited'
              ? errMsg(err)
              : 'Your reservation may already be held. Check its status before booking again.',
          );
          if (err.code !== 'unauthenticated') return;
        }
        throw err;
      }
    } else {
      if (!order || expired(order)) {
        await navigate(true);
        return;
      }
      if (act === 'pay') {
        if (paymentUncertain(order.id)) {
          await navigate();
          return;
        }
        sessionStorage.setItem(paymentKey(order.id), 'checking');
        paymentChecks = 0;
      }
      try {
        await post('orders/' + order.id + '/' + act);
        sessionStorage.removeItem(paymentKey(order.id));
      } catch (err) {
        if (
          ['payment_declined', 'invalid_card', 'unauthenticated', 'rate_limited'].includes(err.code)
        )
          sessionStorage.removeItem(paymentKey(order.id));
        if (err.code === 'unauthenticated') throw err;
        if (route() === previous) {
          await navigate();
          if (currentOrder?.status === 'pending' && !paymentUncertain(order.id))
            feedback(errMsg(err));
        }
        return;
      }
      if (route() === previous) await navigate(true);
    }
  } catch (err) {
    if (unchanged()) {
      if (err.code === 'unauthenticated') showError(err);
      else feedback(errMsg(err));
    }
  } finally {
    inFlight = false;
    main.querySelectorAll('[data-busy]').forEach((b) => {
      b.disabled = false;
      delete b.dataset.busy;
    });
  }
});
document.querySelector('.skip').addEventListener('click', (event) => {
  event.preventDefault();
  main.focus();
  main.scrollIntoView({ block: 'start' });
});
window.addEventListener('popstate', () => {
  const mode = readLook();
  if (mode !== look) {
    look = mode;
    document.body.dataset.look = look;
    if (route() === '/') discover();
  }
});
window.addEventListener('gatehouse-render', () => void navigate(true));
window.addEventListener('gatehouse-account', () => {
  sessionPromise = null;
  clearAllDrafts(sessionStorage);
  localStorage.removeItem('gatehouse.browser');
});
const accountLink = document.querySelector('.site-account');
if (accountLink && localStorage.getItem('gatehouse.account') === 'signed-in') {
  accountLink.textContent = 'Account';
  accountLink.href = '#/account';
}
window.addEventListener('hashchange', () => {
  void navigate(true);
});
void navigate();
