import {
  h,
  button,
  link,
  field,
  form,
  panel,
  head,
  empty,
  notice,
  when,
  money,
  tag,
  cover,
  row,
  hidden,
  values,
  humanError,
  localId,
} from './workspace-ui.js';
const origin = '/local/api/';
const hash = () => location.hash.slice(1) || '/';
const storageKey = 'gatehouse.account';
let active = null;
let flash = '';
export async function api(path, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(path.startsWith('/local/') ? path : origin + path, {
    method,
    headers:
      body != null && !(body instanceof FormData)
        ? { 'Content-Type': 'application/json', ...headers }
        : headers,
    body: body == null ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  if (response.status === 204) return {};
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(new Error('Request failed'), {
      code: data.error?.code || data.error || 'unavailable',
      status: response.status,
    });
  return data;
}
export async function list(path) {
  const items = [];
  const seen = new Set();
  let cursor = '';
  do {
    const page = await api(
      path +
        (path.includes('?') ? '&' : '?') +
        'limit=100' +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
    );
    items.push(...(page.items || []));
    cursor = page.next_cursor;
    if (cursor && seen.has(cursor)) throw Object.assign(new Error(), { code: 'unavailable' });
    seen.add(cursor);
  } while (cursor);
  return items;
}
function named(user) {
  return (
    user &&
    !/^guest-[\da-f-]+@gatehouse\.invalid$/i.test(user.email || '') &&
    user.name !== 'Ticket holder'
  );
}
function nav(user) {
  const anchor = document.querySelector('.site-account');
  if (anchor) {
    anchor.textContent = named(user) ? 'Account' : 'Sign in';
    anchor.href = named(user) ? '#/account' : '#/login';
  }
}
async function me() {
  try {
    const { user } = await api('me');
    nav(user);
    return user;
  } catch (err) {
    if (err.status !== 401 && err.status !== 403) throw err;
    nav(null);
    return null;
  }
}
const gateway = (body) => '<section class="desk-gateway">' + body + '</section>';
const narrow = (body) => '<section class="desk-gateway narrow">' + body + '</section>';
const actions = (...items) => '<div class="desk-actions">' + items.join('') + '</div>';
const film =
  '<div class="desk-film" aria-hidden="true"><img src="/posters/door.webp" alt=""></div>';
const hero = (title, desc, cta) =>
  '<div class="desk-hero"><div class="desk-hero-copy"><h2>' +
  h(title) +
  '</h2><p>' +
  h(desc) +
  '</p>' +
  cta +
  '</div>' +
  film +
  '</div>';
const mirrorNav = () => {
  const a = document.querySelector('.site-account');
  if (a && localStorage.getItem(storageKey) === 'signed-in') {
    a.href = '#/account';
    a.textContent = 'Account';
  }
};
mirrorNav();
export function workspaceRoute(path) {
  return /^\/(?:login|signup|account|orders|queue|host)(?:\/|$)/.test(path);
}
const accountSignal = () => {
  window.dispatchEvent(new Event('gatehouse-account'));
};
const setUser = (user) => {
  if (named(user)) localStorage.setItem(storageKey, 'signed-in');
  else localStorage.removeItem(storageKey);
  nav(user);
  accountSignal();
};
function authPage(path) {
  const signup = path === '/signup';
  return narrow(
    head(
      signup ? 'Create an account' : 'Sign in',
      signup
        ? 'Use your account to keep your bookings and host events.'
        : 'Open your bookings and event workspace.',
    ) +
      form(
        'account-' + (signup ? 'signup' : 'login'),
        (signup ? field('Name', 'name', { required: true, autocomplete: 'name' }) : '') +
          field('Email', 'email', { type: 'email', required: true, autocomplete: 'email' }) +
          field('Password', 'password', {
            type: 'password',
            required: true,
            minlength: signup ? 10 : 1,
            maxlength: 1024,
            autocomplete: signup ? 'new-password' : 'current-password',
            help: signup ? 'Use at least 10 characters.' : '',
          }) +
          button(signup ? 'Create account' : 'Sign in'),
      ) +
      link(
        signup ? 'Use an existing account' : 'Create an account',
        signup ? '#/login' : '#/signup',
        true,
      ),
  );
}
function workspaceMenu(org, parts) {
  const base = '#/host/' + localId(org.id);
  const sections = [
    ['', 'Overview'],
    ['events', 'Events'],
    ['orders', 'Orders'],
    ['members', 'People'],
    ['teams', 'Teams'],
  ];
  if (org.role === 'owner' || org.role === 'lead' || org.can_view_ledger)
    sections.push(['ledger', 'Ledger']);
  if (org.role === 'owner' || org.role === 'lead' || org.can_manage_webhooks)
    sections.push(['webhooks', 'Webhooks']);
  return (
    '<aside class="desk-rail"><a class="desk-rail-title" href="#/host">Host workspace</a><span class="desk-org">' +
    h(org.name) +
    ' / ' +
    h(org.role === 'owner' ? 'Owner' : 'Staff') +
    '</span><nav aria-label="Workspace navigation">' +
    sections
      .map(
        ([slug, title]) =>
          '<a href="' +
          base +
          (slug ? '/' + slug : '') +
          '"' +
          ((parts[0] || '') === slug ? ' aria-current="page"' : '') +
          '>' +
          title +
          '</a>',
      )
      .join('') +
    '</nav></aside>'
  );
}
async function leadAccess(org,user){
  if(org.role !== 'staff') return;
  const prefix='orgs/'+localId(org.id);
  let teams;
  try{teams=await list(prefix+'/teams');}catch(e){if(e.status===404)return;throw e;}
  const leads=new Set();
  for (let start=0;start<teams.length;start+=8) {
    await Promise.all(teams.slice(start,start+8).map(async t=>{
      const people=await list(prefix+'/teams/'+localId(t.id)+'/members');
      if(people.some(m=>m.user?.id===user.id && m.role==='lead'))leads.add(t.id);
    }));
  }
  if(!leads.size)return;
  const parent=new Map(teams.map(t=>[t.id,t.parent_team_id]));
  const leadsTeam=id=>{for(let depth=0;id&&depth<5;depth++,id=parent.get(id)){if(leads.has(id))return true;}return false;};
  org.lead_event_ids=(await list(prefix+'/events')).filter(e=>leadsTeam(e.team_id)).map(e=>e.id);
  org.can_view_ledger=true;org.can_manage_webhooks=true;
}
function homePage(org, events) {
  const base = '#/host/' + localId(org.id);
  const upcoming = events
    .filter((e) => e.status === 'published' && Date.parse(e.starts_at) > Date.now())
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const featured = upcoming[0] || events.find((e) => e.status === 'draft');
  return (
    head(org.name, 'Your event workspace', link('Create event', base + '/events/new')) +
    (featured
      ? hero(
          featured.title,
          (featured.status === 'draft' ? 'Draft event. ' : 'Next event. ') +
            when(featured.starts_at, featured.timezone),
          link('Manage event', base + '/events/' + localId(featured.id)),
        )
      : hero(
          'Plan your first event',
          'Set the date, add tickets and choose when to open bookings.',
          link('Create event', base + '/events/new'),
        )) +
    panel(
      'Events',
      events.length
        ? '<div class="desk-list">' +
            events
              .slice(0, 5)
              .map(
                (e) =>
                  '<a class="desk-row" href="' +
                  base +
                  '/events/' +
                  localId(e.id) +
                  '">' +
                  cover(e, true) +
                  '<div class="desk-copy"><strong>' +
                  h(e.title) +
                  '</strong><small>' +
                  h(when(e.starts_at, e.timezone)) +
                  '</small></div>' +
                  tag(e.status) +
                  '</a>',
              )
              .join('') +
            '</div>'
        : empty('No events yet', 'Your draft and published events will appear here.'),
    ) +
    '<div class="desk-grid">' +
    panel(
      'At the door',
      upcoming.length
        ? row(
            'Open attendee list',
            upcoming[0].title,
            '',
            base + '/events/' + localId(upcoming[0].id) + '/door',
          )
        : empty('No upcoming door list', 'Publish an event to start checking people in.'),
    ) +
    panel(
      'People',
      row('Organization members', 'Manage people and their roles.', '', base + '/members'),
    ) +
    '</div>'
  );
}
async function hostHub(user) {
  const orgs = named(user) ? await list('orgs') : [];
  return gateway(
    head('Host workspace', 'Create events, manage bookings and welcome people at the door.') +
      (orgs.length
        ? panel(
            'Your organizations',
            '<div class="desk-list">' +
              orgs
                .map((o) =>
                  row(
                    o.name,
                    /^studio-[a-f0-9]{24,}$/.test(o.slug) ? 'Local preview organization' : o.slug,
                    tag(o.role),
                    '#/host/' + localId(o.id),
                  ),
                )
                .join('') +
              '</div>',
          )
        : '') +
      hero(
        orgs.length ? 'Start another organization' : 'A home for your events',
        named(user)
          ? 'Create an organization to publish events, sell tickets and invite your team.'
          : 'Sign in to bring your organization, ticket sales and door list together.',
        named(user)
          ? link('Create organization', '#/host/new')
          : link('Sign in to host', '#/login'),
      ) +
      panel(
        'Try the host preview',
        '<p>Open a separate local organization with sample events. ' +
          (named(user)
            ? 'This switches the active account in this browser.'
            : 'Choose owner for sales and people management, or staff for events and check-in.') +
          '</p>' +
          actions(
            form('host-demo', hidden('role', 'owner') + button('Try as owner')),
            form('host-demo', hidden('role', 'staff') + button('Try as staff', true)),
          ),
      ),
  );
}
async function orderHistory(session) {
  await session();
  const data = await fetch('/local/wallet').then(async (r) => {
    if (!r.ok) throw Object.assign(new Error(), { code: 'unauthenticated' });
    return r.json();
  });
  const events = new Map();
  await Promise.all(
    [...new Set(data.orders.map((o) => o.event_id))].map(async (id) => {
      try {
        const e = await api('events/' + localId(id));
        events.set(id, e.event);
      } catch {}
    }),
  );
  return gateway(
    head(
      'My orders',
      'Your reservations, payments and cancellations.',
      link('My tickets', '#/tickets', true),
    ) +
      (data.orders.length
        ? '<div class="desk-list">' +
          data.orders
            .map((o) =>
              row(
                events.get(o.event_id)?.title || 'Unlisted event',
                money(o.total_cents),
                tag(o.status),
                '#/order/' + localId(o.id),
              ),
            )
            .join('') +
          '</div>'
        : empty('No orders yet', 'Choose an event and reserve a ticket to see your order here.') +
          link('Discover events', '#/')),
  );
}
const queueKey = (guest, event, type) => 'gatehouse.wait.' + [guest, event, type].join('.');
async function queuePage(ctx, parts, session) {
  const [, eventId, typeId] = parts;
  if (!eventId || !typeId) throw Object.assign(new Error(), { code: 'not_found' });
  const buyer = await session();
  const { event, ticket_types } = await api('events/' + localId(eventId));
  const t = ticket_types.find((x) => x.id === typeId);
  if (!t) throw Object.assign(new Error(), { code: 'not_found' });
  const path = 'events/' + localId(eventId) + '/ticket-types/' + localId(typeId) + '/waitlist';
  const key = queueKey(buyer.guest, eventId, typeId);
  const joined = Number(localStorage.getItem(key));
  let position;
  try {
    ({ position } = await api(path + '/me'));
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  let promoted;
  if (!position && joined) {
    const orders = await list('me/orders');
    promoted = orders.find(
      (o) =>
        o.event_id === eventId &&
        ['pending', 'paid'].includes(o.status) &&
        Date.parse(o.created_at) >= joined - 5000 &&
        o.items?.some((i) => i.ticket_type_id === typeId),
    );
  }
  ctx.queue = { path, key };
  return narrow(
    '<a class="desk-back" href="#/event/' +
      localId(eventId) +
      '">Back to event</a>' +
      head('Ticket waitlist', event.title) +
      panel(
        t.name,
        position
          ? '<div class="desk-metrics"><div><span>Your place in line</span><strong>' +
              h(position) +
              '</strong></div></div><p>When a ticket opens, Gatehouse holds one for you. Check My orders for your reservation.</p>' +
              actions(
                form('queue-refresh', button('Check my place')),
                form('queue-leave', button('Leave waitlist', true)),
              )
          : promoted
            ? notice('A ticket is ready for you. Open your order to see its status.') +
              link('View my order', '#/order/' + localId(promoted.id))
            : joined
              ? notice(
                  'Your place is no longer on this list. Check your orders for a ticket or an expired reservation.',
                ) + link('View my orders', '#/orders')
              : t.remaining === 0
                ? '<p>Join the line for one ticket. You can leave at any time.</p>' +
                  form('queue-join', button('Join waitlist'))
                : notice('Tickets are available now.') +
                  link('Choose tickets', '#/event/' + localId(eventId)),
      ) +
      link('My orders', '#/orders', true),
  );
}
export async function workspacePage(path, session) {
  const parts = path.slice(1).split('/').map(decodeURIComponent);
  const ctx = { api, list, session };
  let html;
  if (parts[0] === 'queue') html = await queuePage(ctx, parts, session);
  else if (parts[0] === 'orders') html = await orderHistory(session);
  else if (['login', 'signup'].includes(parts[0])) html = authPage(path);
  else {
    const user = await me();
    ctx.user = user;
    if (parts[0] === 'account')
      html = named(user)
        ? narrow(
            head('Your account', user.name) +
              panel(
                'Account details',
                row(
                  'Email',
                  user.email?.endsWith('@gatehouse.invalid') ? 'Local preview account' : user.email,
                ) + actions(link('My orders', '#/orders'), link('Host workspace', '#/host', true)),
              ) +
              form('account-logout', button('Sign out', true)),
          )
        : authPage('/login');
    else if (parts.length === 1) html = await hostHub(user);
    else if (parts[1] === 'new')
      html = named(user)
        ? narrow(
            head(
              'Create organization',
              'An organization owns its events, tickets and memberships.',
            ) +
              form(
                'host-create',
                field('Organization name', 'name', { required: true }) +
                  field('Organization address', 'slug', {
                    required: true,
                    minlength: 3,
                    maxlength: 40,
                    help: 'Use lowercase letters, numbers and hyphens.',
                  }) +
                  button('Create organization'),
              ),
          )
        : authPage('/login');
    else if (!named(user)) html = authPage('/login');
    else {
      const orgs = await list('orgs');
      const org = orgs.find((o) => o.id === parts[1]);
      if (!org) throw Object.assign(new Error(), { code: 'not_found' });
      await leadAccess(org,user);
      Object.assign(ctx, { org, role: org.role, base: '#/host/' + localId(org.id) });
      const section = parts.slice(2);
      let body;
      if (!section[0]) body = homePage(org, await list('orgs/' + localId(org.id) + '/events'));
      else if (section[0] === 'events')
        body = await (await import('./host-events.js')).eventPage(ctx, section);
      else if (section[0] === 'teams')
        body = await (await import('./teams.js')).teamPage(ctx, section);
      else body = await (await import('./host.js')).hostPage(ctx, section);
      html =
        '<div class="desk-layout">' +
        workspaceMenu(org, section) +
        '<div class="desk-pane">' +
        body +
        '</div></div>';
    }
  }
  if (hash() === path) active=ctx;
  return (
    '<div class="desk-message" id="workspace-message" role="status">' + h(flash) + '</div>' + html
  );
}
export function clearFlash() {
  flash = '';
}
function showMessage(msg, role = 'alert', formEl) {
  const el = formEl?.querySelector(':scope > .work-feedback') || document.createElement('p');
  if (!el.isConnected && formEl) {
    el.className = 'desk-notice work-feedback';
    formEl.append(el);
  }
  const out = el.isConnected ? el : document.getElementById('workspace-message');
  if (out) {
    out.setAttribute('role', role);
    out.textContent = msg;
  }
}
let busy = false;
document.addEventListener('submit', async (e) => {
  const el = e.target.closest('form[data-work-form]');
  if (!el) return;
  e.preventDefault();
  if (busy) return;
  busy = true;
  const action = el.dataset.workForm,
    data = values(el),
    start = hash(),
    ctx = active;
  const buttons = [...el.querySelectorAll('button:enabled')];
  buttons.forEach((b) => (b.disabled = true));
  try {
    let result = {};
    if (action === 'account-login' || action === 'account-signup') {
      const reply = await api('auth/' + (action === 'account-login' ? 'login' : 'register'), {
        method: 'POST',
        body: data,
      });
      setUser(reply.user || (await me()));
      result = {
        go: '#/account',
        message: action === 'account-login' ? 'You’re signed in.' : 'Your account is ready.',
      };
    } else if (action === 'account-logout') {
      await api('auth/logout', { method: 'POST' });
      setUser(null);
      result = { go: '#/login', message: 'You’re signed out.' };
    } else if (action === 'host-demo') {
      const reply = await api('/local/demo-workspace', {
        method: 'POST',
        body: { role: data.role },
      });
      setUser(await me());
      result = {
        go: '#/host/' + localId(reply.org_id),
        message: 'Your local ' + data.role + ' workspace is ready.',
      };
    } else if (action === 'host-create') {
      const { org } = await api('orgs', { method: 'POST', body: data });
      result = { go: '#/host/' + localId(org.id), message: 'Organization created.' };
    } else if (action.startsWith('queue-')) {
      if (action === 'queue-join') {
        await api(ctx.queue.path, { method: 'POST' });
        localStorage.setItem(ctx.queue.key, String(Date.now()));
      }
      if (action === 'queue-leave') {
        await api(ctx.queue.path, { method: 'DELETE' });
        localStorage.removeItem(ctx.queue.key);
      }
      result = {
        message:
          action === 'queue-leave'
            ? 'You left the waitlist.'
            : action === 'queue-join'
              ? 'Your place is saved.'
              : 'Waitlist updated.',
      };
    } else if (action.startsWith('event-'))
      result = await (await import('./host-events.js')).eventAction(ctx, action, el);
    else if (action.startsWith('team-'))
      result = await (await import('./teams.js')).teamAction(ctx, action, el);
    else result = await (await import('./host.js')).hostAction(ctx, action, el);
    if (hash() !== start) return;
    flash = result?.message || '';
    if (result?.go && result.go !== location.hash) location.hash = result.go;
    else window.dispatchEvent(new Event('gatehouse-render'));
  } catch (err) {
    if (hash() === start) showMessage(humanError(err), 'alert', el);
  } finally {
    busy = false;
    buttons.forEach((b) => (b.disabled = false));
  }
});
