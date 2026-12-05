// Telling a wait on a database deadlock from a slow machine.
//
// PostgreSQL looks for a deadlock only after a transaction has waited one
// second for a lock, so a request that ran into one answers at least a second
// late (the API then runs the loser again and both answers are right). A busy
// machine can make any request slow too. So a racing request is compared with
// a control request sent at the same moment that takes none of the same
// locks: only a second or more on top of the control counts.
import assert from 'node:assert/strict';
import { api, brief } from './api.mjs';
import { createOrg, registerUser } from './fixtures.mjs';

// The database's deadlock_timeout, less some slack for the control's own noise.
const DEADLOCK_EXTRA_MS = 900;

// One commit can also stall for a second on a busy disk without the control
// stalling with it, so a test may allow this many rounds over the limit. A
// lock order that crosses is over it in a third of the rounds or more.
export const STALLED_ROUNDS_ALLOWED = 2;

export async function timed(request) {
  const started = performance.now();
  const res = await request;
  return { res, ms: Math.round(performance.now() - started) };
}

// An org of its own in which `control()` sends one small write (a new root team).
export async function quietOrg() {
  const owner = await registerUser();
  const org = await createOrg(owner.token);
  let n = 0;
  return {
    // The control must have done its write: the time of a control that failed says nothing.
    control: async () => {
      n += 1;
      const sent = await timed(api('POST', `/api/orgs/${org.id}/teams`, { token: owner.token, body: { name: `Control ${n}` } }));
      assert.equal(sent.res.status, 201, `the control request: ${brief(sent.res)}`);
      return sent;
    },
  };
}

// True when a racing request took a second or more longer than the control sent with it.
export function waitedOnDeadlock(racing, control) {
  return racing.ms - control.ms >= DEADLOCK_EXTRA_MS;
}
