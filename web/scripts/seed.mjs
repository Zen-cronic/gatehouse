import { randomUUID, randomBytes } from 'node:crypto';
import { catalog } from '../public/catalog.js';
const base = (process.env.GATEHOUSE_API || 'http://127.0.0.1:8080/api').replace(/\/+$/, '');
let token;
async function api(path, body) {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok)
    throw new Error(
      'Seed failed, status ' + response.status + ' (' + result.error?.code + ')',
    );
  return result;
}
const existing = new Set();
let cursor;
do {
  const page = await api(
    '/events?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
  );
  page.items.forEach((event) => existing.add(event.title));
  cursor = page.next_cursor;
} while (cursor);
const missing = catalog.filter((row) => !existing.has(row.title));
if (missing.length) {
  const uuid = randomUUID();
  token = (
    await api('/auth/register', {
      email: 'program-' + uuid + '@gatehouse.invalid',
      name: 'Gatehouse listings',
      password: randomBytes(32).toString('hex'),
    })
  ).token;
  const { org } = await api('/orgs', {
    name: 'Gatehouse Toronto listings',
    slug: 'toronto-listings-' + uuid.slice(0, 8),
  });
  for (const row of missing) {
    const { event } = await api('/orgs/' + org.id + '/events', {
      title: row.title,
      description: row.description,
      timezone: 'America/Toronto',
      starts_at_local: row.date + 'T' + row.start,
      ends_at_local: row.date + 'T' + row.end,
    });
    const path = '/orgs/' + org.id + '/events/' + event.id;
    await api(path + '/ticket-types', {
      name: 'General admission',
      price_cents: row.price,
      quantity: 125,
      max_per_order: 4,
    });
    await api(path + '/publish', {});
  }
}
console.log('Published ' + missing.length + ' event listings.');
