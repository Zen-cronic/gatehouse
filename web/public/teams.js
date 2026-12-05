import { button, empty, field, form, h, head, hidden, label, link, localId, notice, panel, row, tag, values } from './workspace-ui.js';

const maxLevel = 5;
const fixtures = new Map();
const orgPath = ctx => 'orgs/' + localId(ctx.org.id);
const scopeFor = ctx => JSON.stringify([ctx.org.id, ctx.user.id]);
const teamsUrl = ctx => ctx.base + '/teams';
const teamUrl = (ctx, id) => teamsUrl(ctx) + '/' + localId(id);
const eventUrl = (ctx, id) => ctx.base + '/events/' + localId(id);
const personName = user => user.name || user.email || 'Organization member';
const teamCount = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;
const muted = text => `<p class="desk-muted">${h(text)}</p>`;
const list = rows => `<div class="desk-list">${rows.join('')}</div>`;
const fields = (...items) => `<div class="desk-fields">${items.join('')}</div>`;
const actions = (...items) => `<div class="desk-actions">${items.join('')}</div>`;
const disclosure = (title, body) => `<details><summary>${h(title)}</summary>${body}</details>`;
const check = text => `<label class="desk-check"><input type="checkbox" name="confirmed" value="yes">${h(text)}</label>`;

function fail(code, publicMessage) {
  throw Object.assign(new Error(code), { code, publicMessage });
}

function unavailable(error) {
  const status = Number(error.status ?? error.statusCode);
  if (status === 401 || status === 403 || ['unauthenticated', 'forbidden'].includes(error.code)) return false;
  // A generic 404 may conceal an authorization refusal. Only a route-specific capability signal qualifies.
  return (status === 404 && error.code === 'route_not_found') ||
    (status === 501 && ['not_implemented', 'unsupported_endpoint'].includes(error.code));
}

function fixtureFor(ctx, role) {
  const key = scopeFor(ctx);
  if (fixtures.has(key)) return fixtures.get(key);

  const teams = [
    ['programming', 'Programming', null],
    ['music', 'Music', 'programming'],
    ['listening', 'Listening sessions', 'music'],
    ['weekend', 'Weekend sessions', 'listening'],
    ['saturday', 'Saturday sessions', 'weekend'],
    ['production', 'Production', null],
  ].map(([id, name, parent]) => ({
    id: 'preview-team-' + id,
    name,
    parent_team_id: parent ? 'preview-team-' + parent : null,
  }));
  const orgMembers = [
    { user: { id: ctx.user.id, name: 'You' }, role },
    { user: { id: 'preview-user-mireille', name: 'Mireille Boucher' }, role: 'staff' },
    { user: { id: 'preview-user-osvaldo', name: 'Osvaldo Mena' }, role: 'staff' },
    { user: { id: 'preview-user-robin', name: 'Robin Savoie' }, role: 'staff' },
  ];
  const [, mireille, osvaldo] = orgMembers;
  const rosters = new Map(teams.map(({ id }) => [id, []]));
  rosters.get('preview-team-programming').push({ user: mireille.user, role: 'lead' });
  rosters.get('preview-team-music').push({ user: osvaldo.user, role: 'member' });
  rosters.get('preview-team-saturday').push({ user: osvaldo.user, role: 'member' });
  if (role === 'staff') rosters.get('preview-team-programming').push({ user: orgMembers[0].user, role: 'lead' });
  const events = [
    { id: 'preview-event-records', title: 'Side A, Side B', status: 'published', team_id: 'preview-team-saturday' },
    { id: 'preview-event-prints', title: 'Small Press Saturday', status: 'draft', team_id: 'preview-team-production' },
    { id: 'preview-event-film', title: '16 mm Matinee', status: 'draft', team_id: null },
  ];
  const fixture = { teams, orgMembers, rosters, events, nextId: 0 };
  fixtures.set(key, fixture);
  return fixture;
}

function describeFixture(fixture, ctx, role) {
  fixture.orgMembers[0].role = role;
  const state = describe(fixture, ctx.user.id, role);
  const actorTeams = state.memberTeams.get(ctx.user.id) || new Set();
  const events = fixture.events.filter(event => state.owner || !event.team_id || !actorTeams.size ||
    state.ancestors(event.team_id).some(team => actorTeams.has(team.id)));
  return { ...state, events, fixture, scope: scopeFor(ctx) };
}

async function load(ctx) {
  if (!ctx.org?.id || !ctx.user?.id) fail('unauthenticated');
  const path = orgPath(ctx);
  // Validate current organization membership before considering preview mode.
  const orgMembers = await ctx.list(path + '/members');
  const actor = orgMembers.find(({ user }) => user.id === ctx.user.id);
  if (!['owner', 'staff'].includes(actor?.role)) fail('not_found');

  let teams;
  try {
    teams = await ctx.list(path + '/teams');
  } catch (error) {
    if (!unavailable(error)) throw error;
    return describeFixture(fixtureFor(ctx, actor.role), ctx, actor.role);
  }

  const getRoster = team => ctx.list(path + '/teams/' + localId(team.id) + '/members');
  const [events, rosterEntries] = await Promise.all([
    ctx.list(path + '/events'),
    Promise.all(teams.map(async team => [team.id, await getRoster(team)])),
  ]);
  return {
    ...describe({ teams, orgMembers, rosters: new Map(rosterEntries), events }, ctx.user.id, actor.role),
    scope: scopeFor(ctx),
  };
}

function describe(data, userId, role) {
  const { teams, rosters, orgMembers } = data;
  const byId = new Map(teams.map(team => [team.id, team]));
  const people = new Map(orgMembers.map(member => [member.user.id, member]));
  const children = new Map();
  const memberTeams = new Map();
  for (const team of teams) {
    const parent = byId.has(team.parent_team_id) ? team.parent_team_id : null;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(team);
    for (const { user } of rosters.get(team.id) || []) {
      if (!memberTeams.has(user.id)) memberTeams.set(user.id, new Set());
      memberTeams.get(user.id).add(team.id);
    }
  }

  function ancestors(id) {
    const chain = [];
    const seen = new Set();
    for (let team = byId.get(id); team && !seen.has(team.id); team = byId.get(team.parent_team_id)) {
      seen.add(team.id);
      chain.push(team);
    }
    return chain;
  }

  const level = id => ancestors(id).length;
  const teamPath = id => ancestors(id).reverse().map(team => team.name).join(' / ');
  const leads = (ancestorId, personId = userId) =>
    (rosters.get(ancestorId) || []).some(({ user, role }) => user.id === personId && role === 'lead');
  const leadsTeam = id => ancestors(id).some(team => leads(team.id));
  const owner = role === 'owner';
  const canManage = id => owner || leadsTeam(id);
  const eligible = (id, personId) => {
    if (owner) return true;
    const memberships = memberTeams.get(personId) || new Set();
    return ancestors(id).filter(team => leads(team.id)).some(root =>
      [...memberships].some(teamId => ancestors(teamId).some(team => team.id === root.id)));
  };
  const ordered = [];
  const visited = new Set();
  function walk(nodes) {
    for (const team of nodes) {
      if (visited.has(team.id)) continue;
      visited.add(team.id);
      ordered.push(team);
      walk(children.get(team.id) || []);
    }
  }
  walk(children.get(null) || []);
  walk(teams);
  return {
    ...data, byId, children, people, memberTeams, ordered, owner, role, ancestors,
    level, teamPath, leads, leadsTeam, canManage, eligible,
  };
}

const membershipCount = (state, id) => state.memberTeams.get(id)?.size || 0;
const firstTeam = (state, id) => state.people.get(id)?.role === 'staff' && membershipCount(state, id) === 0;
const lastTeam = (state, id) => state.people.get(id)?.role === 'staff' && membershipCount(state, id) === 1;
const teamOptions = (state, candidates) => candidates.map(({ id }) => [id, state.teamPath(id)]);
const select = (title, name, options, value, help) => field(title, name, { type: 'select', options, value, help });

function teamForm(state, action, body) {
  return form('team-' + action, hidden('team_scope', state.scope) +
    hidden('team_mode', state.fixture ? 'fixture' : 'official') + body);
}

function createTeam(state, team) {
  const body = (team ? hidden('parent_team_id', team.id) : '') +
    field('Team name', 'name', { required: true }) + button(team ? 'Create child team' : 'Create team');
  return teamForm(state, 'create', body);
}

function validParents(state, team) {
  const subtree = state.ordered.filter(candidate => state.ancestors(candidate.id).some(parent => parent.id === team.id));
  const height = Math.max(...subtree.map(candidate => state.level(candidate.id) - state.level(team.id) + 1));
  const excluded = new Set(subtree.map(candidate => candidate.id));
  return state.ordered.filter(candidate => !excluded.has(candidate.id) && state.level(candidate.id) + height <= maxLevel);
}

function teamRow(ctx, state, team) {
  const roster = state.rosters.get(team.id) || [];
  const leads = roster.filter(member => member.role === 'lead').map(member => personName(member.user));
  const parents = state.ancestors(team.id).slice(1).reverse().map(parent => parent.name).join(' / ');
  const hierarchy = parents ? `Level ${state.level(team.id)} under ${parents}` : 'Level 1 root team';
  const staffing = leads.length ? `Lead${leads.length === 1 ? '' : 's'} ${leads.join(', ')}` : 'No direct lead';
  return row(team.name, `${hierarchy}. ${teamCount(roster.length, 'member')}. ${staffing}.`, '', teamUrl(ctx, team.id));
}

function accessCopy(state, userId, team) {
  if (state.owner) return 'Organization owner. You can manage every team and event.';
  if (team) {
    const source = state.ancestors(team.id).find(ancestor => state.leads(ancestor.id));
    if (source) return source.id === team.id ? 'Organization staff. You lead this team and its child teams.' :
      `Organization staff. You lead this team through ${source.name}.`;
  }
  if (!membershipCount(state, userId)) return 'Organization staff. You can access all events while you have no team.';
  return 'Organization staff. You can access events in your teams and their child teams, plus unassigned events.';
}

function memberPanel(state, team) {
  const roster = state.rosters.get(team.id) || [];
  const members = roster.length ? list(roster.map(({ user, role }) => {
    const orgRole = state.people.get(user.id)?.role;
    return row(personName(user), orgRole ? `Organization ${label(orgRole).toLowerCase()}` : 'Organization member', tag(role));
  })) : empty('No members yet', 'People added to this team appear here.');
  if (!state.canManage(team.id)) return panel('Members', members);

  const rosterIds = new Set(roster.map(({ user }) => user.id));
  const additions = state.orgMembers.filter(({ user }) => !rosterIds.has(user.id) && state.eligible(team.id, user.id));
  const removals = roster.filter(({ user }) => state.owner || membershipCount(state, user.id) > 1);
  const teamId = hidden('team_id', team.id);
  const add = additions.length ? disclosure('Add a member or lead', teamForm(state, 'add-member', teamId +
    fields(select('Organization member', 'user_id', additions.map(({ user, role }) => [
      user.id, `${personName(user)} (${label(role)}${firstTeam(state, user.id) ? ', first team' : ''})`,
    ])), select('Team role', 'role', [['member', 'Member'], ['lead', 'Team lead']])) +
    (state.owner && additions.some(({ user }) => firstTeam(state, user.id)) ?
      muted('A staff member’s first team limits their access to that team, its child teams and unassigned events.') +
      check('Confirm the access change if this is their first team.') : '') + button('Add to team'))) : '';
  const remove = removals.length ? disclosure('Remove a team member', teamForm(state, 'remove-member', teamId +
    select('Team member', 'user_id', removals.map(({ user, role }) => [
      user.id, `${personName(user)} (${label(role)}${lastTeam(state, user.id) ? ', last team' : ''})`,
    ])) + (state.owner && removals.some(({ user }) => lastTeam(state, user.id)) ?
      muted('Removing staff from their last team gives them access to all events in the organization.') +
      check('Confirm the access change if this is their last team.') : '') + button('Remove from team', true))) : '';
  const leadNote = !state.owner ? muted('Leads can add people who already belong to a team they lead. An organization owner handles first and last team changes.') : '';
  return panel('Members', members + add + remove + leadNote);
}

function destinations(state, event) {
  if (state.owner) return state.ordered.filter(team => team.id !== event.team_id);
  if (!state.leadsTeam(event.team_id)) return [];
  return state.ordered.filter(team => team.id !== event.team_id && state.leadsTeam(team.id));
}

function eventRow(ctx, state, event, showTeam) {
  const team = event.team_id ? (state.teamPath(event.team_id) || 'Assigned team') : 'Unassigned';
  const description = showTeam ? `${team}. ${label(event.status)}.` : label(event.status);
  const eventLink = state.fixture ? '' : actions(link('Open event', eventUrl(ctx, event.id), true));
  const choices = teamOptions(state, destinations(state, event));
  if (state.owner && event.team_id) choices.unshift(['', 'No team']);
  const assignment = choices.length ? disclosure(event.team_id ? 'Change assignment' : 'Assign to a team',
    teamForm(state, 'assign-event', hidden('event_id', event.id) + hidden('from_team_id', event.team_id ?? '') +
      select('Destination', 'target_team_id', choices) + button('Save assignment'))) : '';
  return row(event.title, description, eventLink) + assignment;
}

function assignmentList(ctx, state, events, showTeam, emptyTitle, emptyText) {
  return events.length ? list(events.map(event => eventRow(ctx, state, event, showTeam))) : empty(emptyTitle, emptyText);
}

function indexPage(ctx, state) {
  const hierarchy = state.ordered.length ? list(state.ordered.map(team => teamRow(ctx, state, team))) :
    empty('No teams yet', state.owner ? 'Create a root team to start organizing staff and events.' : 'Root teams are created by an organization owner.');
  const assigned = state.events.filter(event => event.team_id);
  const unassigned = state.events.filter(event => !event.team_id);
  return head('Teams', 'Organize staff and assign events by team.') + previewNotice(state) +
    `<div class="desk-lead">${muted(accessCopy(state, ctx.user.id))}</div>` +
    panel('Team hierarchy', hierarchy + (state.owner ? disclosure('Create a root team', createTeam(state)) : '')) +
    panel('Assigned events', assignmentList(ctx, state, assigned, true, 'No assigned events', 'Events assigned to a team appear here.')) +
    panel('Unassigned events', assignmentList(ctx, state, unassigned, false, 'No unassigned events', 'Events without a team appear here.'));
}

function previewNotice(state) {
  return state.fixture ? notice('Teams preview uses example data. Changes reset when you reload.') : '';
}

function settingsPanel(state, team, children, events) {
  const teamId = hidden('team_id', team.id);
  const maxDepth = state.level(team.id) >= maxLevel;
  const addChild = state.canManage(team.id) ? (maxDepth ?
    muted('This team is at level 5, the deepest level.') : disclosure('Create a child team', createTeam(state, team))) : '';
  if (!state.owner) return addChild;

  const parentChoices = [['', 'No parent (root team)'], ...teamOptions(state, validParents(state, team))];
  const update = disclosure('Edit team name or parent', teamForm(state, 'update', teamId + fields(
    field('Team name', 'name', { value: team.name, required: true }),
    select('Parent team', 'parent_team_id', parentChoices, team.parent_team_id || ''),
  ) + button('Save team')));
  const affectsAccess = (state.rosters.get(team.id) || []).some(({ user }) => lastTeam(state, user.id));
  const deleteCopy = affectsAccess ?
    'Deleting this team gives staff who belong only here access to all organization events.' :
    'Deleting this team removes its memberships.';
  const remove = children.length || events.length ? muted('Move this team’s child teams and events before deleting it.') :
    disclosure('Delete team', teamForm(state, 'delete', teamId + muted(deleteCopy) +
      check('Confirm team deletion.') + button('Delete team', true)));
  return addChild + update + remove;
}

function detailPage(ctx, state, id) {
  const team = state.byId.get(id);
  if (!team) fail('not_found');
  const children = state.children.get(id) || [];
  const events = state.events.filter(event => event.team_id === id);
  const active = new Map();
  for (const ancestor of state.ancestors(id)) {
    for (const { user, role } of state.rosters.get(ancestor.id) || []) {
      if (role === 'lead' && !active.has(user.id)) active.set(user.id, { user, source: ancestor });
    }
  }
  const management = settingsPanel(state, team, children, events);
  const leadRows = [...active.values()].map(({ user, source }) =>
    row(personName(user), source.id === id ? 'Lead of this team' : `Inherited from ${source.name}`));
  const childRows = children.map(child => teamRow(ctx, state, child));
  const lineage = state.ancestors(id).slice(1).reverse().map(ancestor => ancestor.name).join(' / ');
  const description = lineage ? `Level ${state.level(id)} under ${lineage}` : 'Level 1 root team';
  return head(team.name, description, actions(link('All teams', teamsUrl(ctx), true))) + previewNotice(state) +
    `<div class="desk-lead">${muted(accessCopy(state, ctx.user.id, team))}</div>` +
    panel('Active leads', leadRows.length ? list(leadRows) : empty('No active leads', 'A lead assigned here or to a parent team can manage this team.')) +
    `<div class="desk-grid">${memberPanel(state, team)}${panel('Child teams', childRows.length ? list(childRows) : empty('No child teams', 'Teams created under this one appear here.'))}</div>` +
    panel('Assigned events', assignmentList(ctx, state, events, false, 'No assigned events', 'Events assigned directly to this team appear here.')) +
    (management ? panel('Team settings', management) : '');
}

export async function teamPage(ctx, parts) {
  const state = await load(ctx);
  return parts[1] === undefined ? indexPage(ctx, state) : detailPage(ctx, state, parts[1]);
}

function requireTeam(state, id) {
  const team = state.byId.get(id);
  if (!team) fail('not_found');
  return team;
}

function requireOwner(state) {
  if (!state.owner) fail('forbidden');
}

function requireConfirmation(input, message) {
  if (input.confirmed !== 'yes') fail('confirmation_required', message);
}

function requireName(input) {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) fail('validation_error');
  return name;
}

export async function teamAction(ctx, action, formEl) {
  const input = values(formEl);
  if (!ctx.org?.id || !ctx.user?.id) fail('unauthenticated');
  if (input.team_scope !== scopeFor(ctx)) {
    fail('team_scope_changed', 'The workspace changed. Reopen Teams and try again.');
  }
  const current = await load(ctx);
  const { fixture } = current;
  if (input.team_mode !== (fixture ? 'fixture' : 'official')) {
    fail('team_mode_changed', 'Team availability changed. Reopen Teams and try again.');
  }
  const state = fixture ? describeFixture(fixture, ctx, current.role) : current;
  const teamsPath = orgPath(ctx) + '/teams';
  const go = input.team_id ? teamUrl(ctx, input.team_id) : teamsUrl(ctx);
  const update = (path, method, body) => ctx.api(path, { method, ...(body === undefined ? {} : { body }) });

  if (action === 'team-create') {
    const parent = input.parent_team_id || null;
    if (parent) {
      requireTeam(state, parent);
      if (!state.canManage(parent)) fail('forbidden');
      if (state.level(parent) >= maxLevel) fail('team_too_deep');
    } else {
      requireOwner(state);
    }
    const body = { name: requireName(input), parent_team_id: parent };
    let team;
    if (fixture) {
      team = { id: 'preview-team-created-' + ++fixture.nextId, ...body };
      fixture.teams.push(team);
      fixture.rosters.set(team.id, []);
    } else {
      ({ team } = await update(teamsPath, 'POST', parent ? body : { name: body.name }));
    }
    return { message: 'Team created.', go: teamUrl(ctx, team.id) };
  }

  if (action === 'team-assign-event') {
    const event = state.events.find(event => event.id === input.event_id);
    if (!event) fail('not_found');
    if ((event.team_id ?? '') !== input.from_team_id) {
      fail('team_assignment_changed', 'This event’s assignment changed. Refresh Teams and try again.');
    }
    if (typeof input.target_team_id !== 'string') fail('validation_error');
    const target = input.target_team_id || null;
    if (target) requireTeam(state, target);
    if (!state.owner && (!state.leadsTeam(event.team_id) || !state.leadsTeam(target))) fail('forbidden');
    if (fixture) event.team_id = target;
    else await update(orgPath(ctx) + '/events/' + localId(event.id), 'PATCH', { team_id: target });
    return { message: target ? 'Event assigned.' : 'Event is now unassigned.' };
  }

  const team = requireTeam(state, input.team_id);
  const path = teamsPath + '/' + localId(team.id);
  const roster = state.rosters.get(team.id);
  if (action === 'team-update') {
    requireOwner(state);
    if (typeof input.parent_team_id !== 'string') fail('validation_error');
    const parent = input.parent_team_id || null;
    if (parent) {
      requireTeam(state, parent);
      if (state.ancestors(parent).some(ancestor => ancestor.id === team.id)) fail('team_cycle');
      if (!validParents(state, team).some(candidate => candidate.id === parent)) fail('team_too_deep');
    }
    const body = { name: requireName(input), parent_team_id: parent };
    if (fixture) Object.assign(team, body);
    else await update(path, 'PATCH', body);
    return { message: 'Team updated.', go };
  }

  if (action === 'team-delete') {
    requireOwner(state);
    if (state.children.get(team.id)?.length || state.events.some(event => event.team_id === team.id)) fail('team_not_empty');
    requireConfirmation(input, 'Confirm team deletion before continuing.');
    if (fixture) {
      fixture.teams.splice(fixture.teams.indexOf(team), 1);
      fixture.rosters.delete(team.id);
    } else {
      await update(path, 'DELETE');
    }
    return { message: 'Team deleted.', go: teamsUrl(ctx) };
  }

  if (action === 'team-add-member' || action === 'team-remove-member') {
    const person = state.people.get(input.user_id);
    if (!person) fail('not_found');
    if (!state.canManage(team.id)) fail('forbidden');
    const index = roster.findIndex(({ user }) => user.id === person.user.id);
    if (action === 'team-add-member') {
      if (!state.eligible(team.id, person.user.id)) fail('forbidden');
      if (!['lead', 'member'].includes(input.role)) fail('validation_error');
      if (index >= 0) fail('already_member');
      if (firstTeam(state, person.user.id)) requireConfirmation(input, 'Confirm the access change before adding this staff member to their first team.');
      if (fixture) roster.push({ user: person.user, role: input.role });
      else await update(path + '/members', 'POST', { user_id: person.user.id, role: input.role });
      return { message: input.role === 'lead' ? 'Team lead added.' : 'Team member added.', go };
    }
    if (index < 0) fail('not_found');
    if (!state.owner && membershipCount(state, person.user.id) === 1) fail('forbidden');
    if (lastTeam(state, person.user.id)) requireConfirmation(input, 'Confirm the access change before removing this staff member from their last team.');
    if (fixture) roster.splice(index, 1);
    else await update(path + '/members/' + localId(person.user.id), 'DELETE');
    return { message: 'Team member removed.', go };
  }

  fail('validation_error');
}
