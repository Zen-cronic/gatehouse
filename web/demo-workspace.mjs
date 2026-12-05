import { randomUUID, randomBytes } from 'node:crypto';
import { failure } from './bridge.mjs';
import { AUTH, DEMO, parseJSON, readBody } from './local-api.mjs';

const freshPassword = () => randomBytes(32).toString('base64url');
const idOf = (value) => {
  if (typeof value?.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(value.id))
    throw failure(502, 'unavailable');
  return value.id;
};
export function demoHandler(sessions, upstream) {
  const pending = new Set();
  return async (req, res) => {
    const role = parseJSON(await readBody(req, 1024))?.role;
    if (role !== 'staff' && role !== 'owner') throw failure(400, 'validation_error');
    const active = sessions.get(req, AUTH);
    const record =
      sessions.get(req, DEMO) || sessions.issue(res, DEMO, { namespace: randomUUID() });
    if (pending.has(record.id)) throw failure(409, 'workspace_busy');
    if (pending.size >= 4) {
      res.setHeader('Retry-After', '2');
      throw failure(429, 'rate_limited');
    }
    pending.add(record.id);
    let space = record.data;
    const save = () => {
      if (!sessions.save(record)) throw failure(409, 'session_changed');
    };
    const post = (path, token, body, key) => upstream(path, { method: 'POST', body, token, key });
    // Record intent before a create. If its acknowledgement was lost, search
    // only the unfinished fixture owned by these newly minted accounts.
    async function step(name, create, recover) {
      if (space[name]) return;
      let value;
      if (space.pending === name && recover) value = await recover();
      if (!value) {
        space.pending = name;
        save();
        value = await create();
      }
      space[name] = value;
      delete space.pending;
      save();
    }
    async function findOwned(path, match, token = space.owner.token) {
      let cursor;
      do {
        const query = '?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
        const page = await upstream(path, { token, query });
        const item = page.items.find(match);
        if (item) return item;
        cursor = page.next_cursor;
      } while (cursor);
    }
    async function loginRole() {
      const { email, password } = space[role];
      const { token } = await post('/auth/login', undefined, { email, password });
      if (!token) throw failure(502, 'unavailable');
      return token;
    }
    try {
      let roleToken;
      if (space.paid) {
        roleToken = await loginRole();
        // Membership management in the demo is real. Preserve the operator's
        // edits and start a fresh fixture if the requested role no longer exists.
        const membership = await findOwned('/orgs', (item) => item.id === space.org_id, roleToken);
        if (membership?.role !== role) {
          roleToken = undefined;
          space = { namespace: randomUUID() };
          record.data = space;
          save();
        }
      }
      for (const kind of ['owner', 'staff']) {
        if (space[kind]) continue;
        const email = kind + '-' + space.namespace + '@gatehouse.invalid';
        const password = space.signupPassword ?? freshPassword();
        space.signupPassword = password;
        const credentials = { email, password };
        const account = (result) => {
          if (!result.token || result.user?.email !== email) throw failure(502, 'unavailable');
          return { ...credentials, token: result.token, id: idOf(result.user) };
        };
        await step(
          kind,
          async () =>
            account(
              await post('/auth/register', undefined, {
                ...credentials,
                name: kind === 'owner' ? 'Studio organizer' : 'Box office staff',
              }),
            ),
          async () => {
            try {
              return account(await post('/auth/login', undefined, credentials));
            } catch (err) {
              if (err.status !== 401) throw err;
            }
          },
        );
        delete space.signupPassword;
        save();
      }
      const owner = space.owner.token,
        staff = space.staff.token;
      const slug = 'studio-' + space.namespace.replaceAll('-', '');
      await step(
        'org_id',
        async () =>
          idOf(
            (
              await post('/orgs', owner, {
                name: 'Gatehouse Studio',
                slug,
              })
            ).org,
          ),
        async () =>
          (await findOwned('/orgs', (item) => item.slug === slug && item.role === 'owner'))?.id,
      );
      const org = '/orgs/' + space.org_id;
      await step(
        'member',
        async () => {
          await post(org + '/members', owner, { email: space.staff.email, role: 'staff' });
          return true;
        },
        async () =>
          !!(await findOwned(
            org + '/members',
            (item) => item.user?.id === space.staff.id && item.role === 'staff',
          )),
      );
      const title = 'Studio open house';
      await step(
        'event_id',
        async () => {
          const date = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
          return idOf(
            (
              await post(org + '/events', owner, {
                title,
                description: 'Meet the artists and tour the studio.',
                timezone: 'America/Toronto',
                starts_at_local: date + 'T18:00',
                ends_at_local: date + 'T20:00',
              })
            ).event,
          );
        },
        async () => (await findOwned(org + '/events', (item) => item.title === title))?.id,
      );
      const event = org + '/events/' + space.event_id;
      const tier = 'Studio admission';
      await step(
        'type_id',
        async () =>
          idOf(
            (
              await post(event + '/ticket-types', owner, {
                name: tier,
                price_cents: 1200,
                quantity: 32,
                max_per_order: 4,
              })
            ).ticket_type,
          ),
        async () => {
          const detail = await upstream(event, { token: owner });
          return detail.ticket_types.find((t) => t.name === tier)?.id;
        },
      );
      if (!space.published) {
        await post(event + '/publish', owner);
        space.published = true;
        save();
      }
      if (!space.paid) {
        // An acknowledged or ambiguous pay is always reconciled before retry.
        const orderDetail = space.order_id
          ? (await upstream('/orders/' + space.order_id, { token: staff })).order
          : null;
        let status = orderDetail?.status;
        if (!orderDetail || status === 'expired' || status === 'cancelled') {
          if (!space.orderKey || orderDetail) space.orderKey = randomUUID();
          delete space.order_id;
          save();
          const { order } = await post(
            '/events/' + space.event_id + '/orders',
            staff,
            { items: [{ ticket_type_id: space.type_id, quantity: 2 }] },
            space.orderKey,
          );
          space.order_id = idOf(order);
          status = order.status;
          save();
        }
        if (status === 'pending')
          await post('/orders/' + space.order_id + '/pay', staff, {
            card_number: '4242'.repeat(4),
          });
        else if (status !== 'paid') throw failure(409, 'invalid_order_state');
        space.paid = true;
        // Setup credentials are never used as browser sessions or looked up by org name.
        delete space.owner.token;
        delete space.staff.token;
        save();
      }
      const token = roleToken || (await loginRole());
      save();
      sessions.issue(res, AUTH, { token });
      sessions.revoke(active);
      return { org_id: space.org_id, role, event_id: space.event_id, order_id: space.order_id };
    } finally {
      pending.delete(record.id);
    }
  };
}
