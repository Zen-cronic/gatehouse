import {
  button, cover, empty, field, form, h, head, hidden, link, localId, money, panel, row, tag, values, when,
} from './workspace-ui.js';

const eventsPath = ctx => `orgs/${localId(ctx.org.id)}/events`;
const eventsRoute = ctx => `${ctx.base}/events`;
const eventRoute = (ctx, id) => `${eventsRoute(ctx)}/${localId(id)}`;
const isMember = ctx => ctx.role === 'owner' || ctx.role === 'staff';
const muted = text => `<p class="desk-muted">${h(text)}</p>`;
const fields = (...inputs) => `<div class="desk-fields">${inputs.join('')}</div>`;
const actions = (...items) => `<div class="desk-actions">${items.join('')}</div>`;
const list = entries => `<div class="desk-list">${entries.join('')}</div>`;
const lead = (...items) => `<div class="desk-lead">${items.join('')}</div>`;
const publishNote = 'Add a ticket type before publishing.';
const cancelNote = 'Cancelling voids all tickets, refunds paid tickets, cancels pending orders and clears the waitlist. This action is permanent.';

let doorState;

function doorStateFor(ctx, id) {
  const key = JSON.stringify([ctx.user?.id, ctx.org.id, id]);
  if (doorState?.key !== key) doorState = { key, query: '', rejectedRows: [] };
  return doorState;
}

function eventForm(ctx, event, teamChoices) {
  const editing = Boolean(event);
  const { options, current } = teamChoices;
  const team = options.length ? field('Team', 'team_id', {
    type: 'select', options, value: event?.team_id || '',
  }) : current ? `<div class="desk-field"><span>Team</span><p class="desk-muted">${h(current)}</p></div>` : '';
  return form(editing ? 'event-update' : 'event-create',
    (editing ? hidden('event_id', event.id) : '') +
    field('Event title', 'title', { value: event?.title, required: true }) +
    field('Description', 'description', { type: 'textarea', value: event?.description }) +
    fields(
      field('Starts', 'starts_at_local', { type: 'datetime-local', step: '0.001', value: event?.starts_at_local, required: true }),
      field('Ends', 'ends_at_local', { type: 'datetime-local', step: '0.001', value: event?.ends_at_local, required: true }),
    ) +
    (team ? fields(timezoneField(event), team) : timezoneField(event)) +
    actions(button(editing ? 'Save event details' : 'Create draft'), editing ? '' : link('Cancel', eventsRoute(ctx), true)),
  );
}

function timezoneField(event) {
  return field('Event time zone', 'timezone', {
    value: event?.timezone ?? 'America/Toronto', required: true,
    help: 'Enter a time zone such as America/Toronto. Event times use this zone.',
  });
}

async function teamOptions(ctx, event) {
  const teamChoices = { options: [], current: '' };
  if (event?.status === 'cancelled') return teamChoices;
  const teamPath = `orgs/${localId(ctx.org.id)}/teams`;
  const teams = await ctx.list(teamPath).catch(error => {
    if (error.code === 'not_found' || error.status === 404) return [];
    throw error;
  });
  if (!teams.length) return teamChoices;

  const byId = new Map(teams.map(team => [team.id, team]));
  function ancestry(team) {
    const chain = [];
    for (let parent = team; parent && chain.length < 5; parent = byId.get(parent.parent_team_id)) {
      chain.unshift(parent);
    }
    return chain;
  }

  const owner = ctx.role === 'owner';
  const currentTeam = ancestry(byId.get(event?.team_id));
  teamChoices.current = currentTeam.map(team => team.name).join(' / ');
  const memberships = new Map();
  if (!owner) {
    if (event && !event.team_id) return teamChoices;
    // Membership is listed by team, so lookup in batches to keep requests bounded.
    for (let start = 0; start < teams.length; start += 10) {
      await Promise.all(teams.slice(start, start + 10).map(async team => {
        const members = await ctx.list(`${teamPath}/${localId(team.id)}/members`);
        const membership = members.find(member => member.user?.id === ctx.user?.id);
        if (membership) memberships.set(team.id, membership.role);
      }));
    }
  }

  const leads = chain => chain.some(team => memberships.get(team.id) === 'lead');
  const covers = chain => !memberships.size || chain.some(team => memberships.has(team.id));
  if (!owner && event && !leads(currentTeam)) return teamChoices;

  const options = teams.map(ancestry)
    .filter(chain => owner || (event ? leads(chain) : covers(chain)))
    .map(chain => [chain.at(-1).id, chain.map(team => team.name).join(' / ')])
    .sort((a, b) => a[1].localeCompare(b[1]));
  if (!event || owner) options.unshift(['', 'No team']);
  if (options.length > 1) teamChoices.options = options;
  return teamChoices;
}

function ticketFields(type) {
  return field('Ticket name', 'name', { value: type?.name, required: true }) + fields(
    field('Price (CAD)', 'price', {
      type: 'number', value: type ? (type.price_cents / 100).toFixed(2) : '0.00',
      min: 0, max: 1_000_000, step: '0.01', required: true,
    }),
    field('Capacity', 'quantity', { type: 'number', value: type?.quantity, min: 1, max: 1_000_000, step: 1, required: true }),
    field('Maximum per order', 'max_per_order', { type: 'number', value: type?.max_per_order ?? 10, min: 1, max: 1_000, step: 1, required: true }),
  ) + fields(
    field('Sales open (UTC)', 'sales_start', {
      type: 'datetime-local', step: '0.001', value: type?.sales_start?.replace(/Z$/, ''), help: 'Leave blank to open on publication.',
    }),
    field('Sales close (UTC)', 'sales_end', {
      type: 'datetime-local', step: '0.001', value: type?.sales_end?.replace(/Z$/, ''), help: 'Sales close at the event start or at this earlier time.',
    }),
  );
}

function ticketSales(type, event) {
  const zone = event.timezone;
  const close = type.sales_end && Date.parse(type.sales_end) < Date.parse(event.starts_at) ? type.sales_end : event.starts_at;
  return `Sales open ${type.sales_start ? when(type.sales_start, zone) : 'on publication'}, close ${when(close, zone)}`;
}

function ticketPanel(event, types) {
  const editing = event.status !== 'cancelled';
  const entries = types.map(type => {
    const price = type.price_cents === 0 ? 'Free' : money(type.price_cents);
    const summary = `${price}, ${type.remaining} of ${type.quantity} available`;
    const details = `<small>${h(ticketSales(type, event))}</small>`;
    if (!editing) return row(type.name, summary);
    return `<details><summary>${h(type.name)} — ${h(summary)}</summary>${details}${form('event-ticket-update',
      hidden('event_id', event.id) + hidden('ticket_type_id', type.id) + ticketFields(type) + button('Save ticket type'),
    )}</details>`;
  });
  const add = editing ? `<details${types.length ? '' : ' open'}><summary>Add ticket type</summary>${form('event-ticket-create',
    hidden('event_id', event.id) + ticketFields() + button('Add ticket type'),
  )}</details>` : '';
  return panel('Tickets & sales', muted('Buyers pay the ticket price. Gatehouse adds no booking fees.') +
    (entries.length ? entries.join('') : editing ? '' : empty('No ticket types', 'No tickets were set up for this event.')) + add,
  );
}

function coverPanel(event) {
  const uploaded = Boolean(event.cover_url);
  const image = event.status === 'published' ? cover(event) : '';
  const preview = image || (uploaded ? muted('Cover uploaded. It appears on the public listing after you publish.') : '');
  return panel('Event cover', preview + form('event-cover',
    hidden('event_id', event.id) +
    field('Cover image', 'file', { type: 'file', accept: 'image/png,image/jpeg', required: true, help: 'PNG or JPEG, up to 5 MB.' }) +
    button(uploaded ? 'Replace cover' : 'Upload cover', true),
  ));
}

function eventDetail(ctx, event, types, teams) {
  const url = eventRoute(ctx, event.id);
  const editing = event.status !== 'cancelled';
  const door = link(editing ? 'Attendees & check-in' : 'View attendees', `${url}/door`, event.status !== 'published');
  const buyer = event.status === 'published' ? link('View public event', `#/event/${localId(event.id)}`, true) : '';
  const publish = event.status === 'draft' && types.length ? form('event-publish',
    hidden('event_id', event.id) + button('Publish event'),
  ) : '';
  const cancel = editing && ctx.role === 'owner' ? panel('', `<details><summary>Cancel event</summary>${form('event-cancel',
    hidden('event_id', event.id) + muted(cancelNote) +
    '<label class="desk-check"><input type="checkbox" name="confirm" required> I understand the effect on tickets and orders.</label>' +
    button('Confirm cancellation', true),
  )}</details>`) : '';
  const date = `${when(event.starts_at, event.timezone)} to ${when(event.ends_at, event.timezone)} (${event.timezone})`;
  return lead(
    link('All events', eventsRoute(ctx), true),
    head(event.title, date, tag(event.status)),
    actions(publish, door, buyer),
    event.status === 'draft' && !types.length ? muted(publishNote) : '',
  ) + (editing ? `<div class="desk-grid">${panel('Event details', eventForm(ctx, event, teams))}${coverPanel(event)}</div>` : panel('Event details', muted(event.description))) +
    ticketPanel(event, types) + cancel;
}

function attendeeRow(ticket, types, timezone) {
  const typeName = types.get(ticket.ticket_type_id) || ticket.ticket_type || '';
  const checkedIn = ticket.checked_in_at ? `Checked in ${when(ticket.checked_in_at, timezone)}` : '';
  const description = [ticket.holder_name ? ticket.holder_email : '', typeName, checkedIn].filter(Boolean).join(' / ');
  return row(ticket.holder_name || ticket.holder_email, description, tag(ticket.status));
}

async function doorPage(ctx, path, event, ticketTypes) {
  const state = doorStateFor(ctx, event.id);
  const query = state.query ? `?${new URLSearchParams({ q: state.query })}` : '';
  const attendees = await ctx.list(`${path}/attendees${query}`);
  const types = new Map(ticketTypes.map(type => [type.id, type.name]));
  const eventInput = hidden('event_id', event.id);
  const editing = event.status !== 'cancelled';
  const checkIn = editing ? panel('Check in a ticket', form('event-check-in',
    eventInput + field('Ticket code', 'code', { required: true, autocomplete: 'off', help: 'Scan or enter the code on the attendee’s ticket.' }) +
    button('Check in'),
  )) : '';
  const csvReport = state.rejectedRows.length ? '<details open><summary>Skipped CSV rows</summary><ul>' +
    state.rejectedRows.map(error => `<li>Row ${h(error.row)}. ${h(error.reason)}</li>`).join('') + '</ul></details>' : '';
  const csvImport = editing && ticketTypes.length ? `<details><summary>Import complimentary tickets</summary>${form('event-import',
    eventInput + field('Attendee CSV', 'file', {
      type: 'file', accept: '.csv,text/csv', required: true,
      help: 'Use UTF-8 with the columns email, name, ticket_type. Use existing ticket type names. Up to 1 MB or 1,000 rows.',
    }) + button('Import CSV', true),
  )}</details>` : '';
  const search = form('event-search', eventInput +
    field('Search by name or email', 'q', { type: 'search', value: state.query }) +
    button('Search attendees', true),
  ) + (state.query ? form('event-search-clear', eventInput + button('Clear search', true)) : '');
  return lead(
    link('Event details', eventRoute(ctx, event.id), true),
    head('Attendees & check-in', event.title, tag(event.status)),
  ) + checkIn + panel('Attendee list', search + (attendees.length
    ? list(attendees.map(ticket => attendeeRow(ticket, types, event.timezone)))
    : state.query ? empty('No matching attendees', 'Try a different name or email.') : empty('No attendees yet', 'Issued tickets will appear here.')) +
    `<p>${link('Export attendees CSV', `/local/api/${path}/attendees.csv`, true)}</p>` + csvReport + csvImport,
  );
}

export async function eventPage(ctx, parts) {
  if (!isMember(ctx)) return empty('Events unavailable', 'Sign in with an account that belongs to this organization.');
  const [, eventId, view] = parts;
  if (view !== 'door') doorState = undefined;
  if (!eventId) {
    const events = await ctx.list(eventsPath(ctx));
    return head('Events', `Manage events for ${ctx.org.name}.`, link('Create event', `${eventsRoute(ctx)}/new`)) +
      (events.length ? list(events.map(event => `<a class="desk-row" href="${h(eventRoute(ctx, event.id))}">${cover(
        event.status === 'published' ? event : { ...event, cover_url: null }, true,
      )}<div class="desk-copy"><strong>${h(event.title)}</strong><small>${h(when(event.starts_at, event.timezone))}</small></div>${tag(event.status)}</a>`))
        : empty('No events yet', 'Create a draft to set the date and add tickets.'));
  }
  if (eventId === 'new' && !view) {
    return lead(link('All events', eventsRoute(ctx), true), head('Create an event', 'Set the date and details first. Add tickets to your draft before publishing.')) +
      eventForm(ctx, null, await teamOptions(ctx, null));
  }
  if (parts.length > 3 || (view && view !== 'door')) return empty('Page unavailable', 'Return to Events to open an event.');

  const path = `${eventsPath(ctx)}/${localId(eventId)}`;
  const { event, ticket_types: ticketTypes } = await ctx.api(path);
  return view === 'door' ? doorPage(ctx, path, event, ticketTypes) : eventDetail(ctx, event, ticketTypes, await teamOptions(ctx, event));
}

function inputError(publicMessage) {
  return Object.assign(new Error(publicMessage), { publicMessage });
}

function eventBody(data) {
  return {
    title: data.title.trim(), description: data.description,
    timezone: data.timezone.trim(), starts_at_local: data.starts_at_local, ends_at_local: data.ends_at_local,
    ...(Object.hasOwn(data, 'team_id') ? { team_id: data.team_id || null } : {}),
  };
}

function ticketBody(data, editing) {
  const price = Number(data.price) * 100;
  const cents = Math.round(price);
  if (!data.price || !Number.isFinite(price) || Math.abs(price - cents) > 0.00001) {
    throw inputError('Enter a price in Canadian dollars with up to two decimal places.');
  }
  const body = {
    name: data.name.trim(), price_cents: cents,
    quantity: Number(data.quantity), max_per_order: Number(data.max_per_order || 10),
  };
  for (const key of ['sales_start', 'sales_end']) {
    if (data[key]) body[key] = `${data[key]}Z`;
    else if (editing) body[key] = null;
  }
  return body;
}

export async function eventAction(ctx, action, formEl) {
  if (!isMember(ctx) || (action === 'event-cancel' && ctx.role !== 'owner')) {
    throw inputError('Your role does not allow this action.');
  }
  const data = values(formEl);
  if (action === 'event-create') {
    const { event } = await ctx.api(eventsPath(ctx), { method: 'POST', body: eventBody(data) });
    return { message: 'Draft created. Add a ticket type before publishing.', go: eventRoute(ctx, event.id) };
  }

  const id = data.event_id;
  if (!id) throw inputError('Open the event again and retry.');
  const path = `${eventsPath(ctx)}/${localId(id)}`;
  switch (action) {
    case 'event-update':
      await ctx.api(path, { method: 'PATCH', body: eventBody(data) });
      return { message: 'Event details saved.' };
    case 'event-publish':
      await ctx.api(`${path}/publish`, { method: 'POST' });
      return { message: 'Event published.' };
    case 'event-cancel':
      if (data.confirm !== 'on') throw inputError('Confirm the cancellation before continuing.');
      await ctx.api(`${path}/cancel`, { method: 'POST' });
      return { message: 'Event cancelled.' };
    case 'event-ticket-create':
    case 'event-ticket-update': {
      const editing = action === 'event-ticket-update';
      const suffix = editing ? `/${localId(data.ticket_type_id)}` : '';
      await ctx.api(`${path}/ticket-types${suffix}`, { method: editing ? 'PATCH' : 'POST', body: ticketBody(data, editing) });
      return { message: editing ? 'Ticket type saved.' : 'Ticket type added.' };
    }
    case 'event-cover':
    case 'event-import': {
      const importing = action === 'event-import';
      if (!(data.file instanceof Blob) || !data.file.size) throw inputError('Choose a file to upload.');
      if (data.file.size > (importing ? 1 : 5) * 1_048_576) {
        throw inputError(importing ? 'Choose a CSV file up to 1 MB.' : 'Choose a cover image up to 5 MB.');
      }
      const body = new FormData();
      body.append('file', data.file);
      if (!importing) {
        await ctx.api(`${path}/cover`, { method: 'PUT', body });
        return { message: 'Event cover saved.' };
      }
      const state = doorStateFor(ctx, id);
      state.rejectedRows = [];
      const { imported, errors } = await ctx.api(`${path}/attendees/import`, { method: 'POST', body });
      state.rejectedRows = errors;
      if (imported) state.query = '';
      return { message: `${imported} ${imported === 1 ? 'ticket' : 'tickets'} imported.${errors.length ? ` ${errors.length} ${errors.length === 1 ? 'row' : 'rows'} skipped.` : ''}` };
    }
    case 'event-check-in': {
      const code = data.code.trim();
      if (!code) throw inputError('Enter the code on the attendee’s ticket.');
      const { ticket } = await ctx.api(`${path}/check-in`, { method: 'POST', body: { code } }).catch(error => {
        if (error.code === 'not_found') throw inputError('No ticket for this event matches that code.');
        throw error;
      });
      return { message: `Checked in ${ticket.holder_name || ticket.holder_email || 'one attendee'}.` };
    }
    case 'event-search':
    case 'event-search-clear':
      doorStateFor(ctx, id).query = action === 'event-search' ? data.q.trim() : '';
      return { message: '' };
    default:
      throw inputError('This event action is unavailable.');
  }
}
