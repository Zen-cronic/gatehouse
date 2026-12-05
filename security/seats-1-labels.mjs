// Seats scenario 1: seat labels with odd forms and at the length limits, on
// ticket type creation and in order lines.
//
//   Pass: a 4xx with the spec's error shape, or a correct success; never a 5xx;
//   no stored label outside "1 to 10 characters: letters, digits and hyphens".
//
//   BASE_URL=http://localhost:8191 node security/seats-1-labels.mjs

import { api, fx, check, note, summary, show, errorShape, LABEL_RULE, seatTT, seatedEvent, seatMap, mapString, order } from './seats-common.mjs';

const owner = await fx.registerUser();
const org = await fx.createOrg(owner.token, { name: 'Lakeshore Stage Company' });
const draft = await fx.createEvent(owner.token, org.id);

const odd = [
  ['empty', ''],
  ['10 chars', 'ABCDEFGHIJ'],
  ['11 chars', 'ABCDEFGHIJK'],
  ['hyphen only', '-'],
  ['Latin letter with accent (precomposed)', 'É1'],
  ['Cyrillic look-alike A', 'А1'],
  ['Greek look-alike A', 'Α1'],
  ['Kelvin sign K', 'K1'],
  ['dotless i', 'ı1'],
  ['sharp s', 'ß1'],
  ['full-width digits', 'Ａ１'],
  ['Arabic-Indic digit', 'A١'],
  ['combining acute', 'Á1'],
  ['10 base chars + combining marks', `ABCDEFGHI${'J́'}`],
  ['zero-width space', 'A​1'],
  ['NUL', 'A\u00001'],
  ['tab', 'A\t1'],
  ['newline', 'A\n1'],
  ['DEL', 'A\u007F1'],
  ['leading space', ' A1'],
  ['trailing space', 'A1 '],
  ['underscore', 'A_1'],
  ['SQL fragment', "A1' OR 1=1--"],
  ['SQL short', "'--"],
  ['template fragment', '{{7*7}}'],
  ['template short', '${7*7}'],
  ['percent', 'A%'],
  ['emoji', 'A\u{1F600}'],
  ['RTL override', 'A‮1'],
  ['lone surrogate', 'A\uD800'],
  ['very long (10,000)', 'A'.repeat(10000)],
];
const nonStrings = [
  ['number', 12],
  ['zero', 0],
  ['float', 1.5],
  ['null', null],
  ['true', true],
  ['nested array', ['A1']],
  ['object', { label: 'A1' }],
];

// Ticket type creation: one odd label next to a normal one.
for (const [name, label] of [...odd, ...nonStrings]) {
  const res = await seatTT(owner.token, org, draft, ['Z9', label]);
  if (res.status >= 500) {
    check(`create: ${name} gives no 5xx`, false, show(res));
    continue;
  }
  if (res.status === 201) {
    const evMap = await api('GET', `/api/orgs/${org.id}/events/${draft.id}`, { token: owner.token });
    // The map is public only once published, so decide from what was accepted.
    const stored = typeof label === 'string' ? label : String(label);
    const okForm = typeof label === 'string' && LABEL_RULE.test(label);
    const unicodeLetterForm = typeof label === 'string' && /^[\p{L}\p{Nd}-]{1,10}$/u.test(label);
    if (okForm) check(`create: ${name} accepted (valid form)`, true);
    else if (unicodeLetterForm) {
      note(`create: ${name} (${JSON.stringify(label)}) accepted: a non-ASCII letter or digit; spec says "letters, digits and hyphens", ASCII not stated`);
      check(`create: ${name} accepted, at least Unicode letters/digits`, true);
    } else check(`create: ${name} must be refused (spec: 1 to 10 letters, digits, hyphens)`, false, `sent ${JSON.stringify(stored).slice(0, 60)}: ${show(res)} ${evMap.status}`);
  } else {
    const valid = typeof label === 'string' && LABEL_RULE.test(label);
    check(`create: ${name} -> ${res.status} ${res.body?.error?.code ?? ''}`, res.status >= 400 && res.status < 500 && errorShape(res) && !valid, show(res));
  }
}

// Labels that differ only in case, exact duplicates, and the list itself.
const listCases = [
  ['labels differing only in case', ['A1', 'a1'], 400],
  ['exact duplicate', ['A1', 'A1'], 400],
  ['empty list', [], 400],
  ['seats as a string', 'A1', 400],
  ['seats as an object', { A1: true }, 400],
  ['seats null and no quantity', null, 400],
];
for (const [name, seats, want] of listCases) {
  const res = await seatTT(owner.token, org, draft, seats);
  check(`create: ${name} -> ${want}`, res.status === want && errorShape(res), show(res));
}
{
  const res = await api('POST', `/api/orgs/${org.id}/events/${draft.id}/ticket-types`, { token: owner.token, body: { name: 'Both', price_cents: 100, quantity: 2, seats: ['A1', 'A2'] } });
  check('create: seats and quantity both -> 400', res.status === 400 && errorShape(res), show(res));
}

// Order lines: published event with known seats.
const { owner: o2, ev, tt } = await seatedEvent(['A1', 'A2', 'K1', 'I1', 'SS1', 'B-3']);
const buyer = await fx.registerUser();
const before = mapString((await seatMap(ev.id, tt.id)).items);
for (const [name, label] of [...odd, ...nonStrings, ['lower-case of a real seat is handled below', undefined]]) {
  if (label === undefined) continue;
  const res = await order(buyer.token, ev.id, [{ ticket_type_id: tt.id, seats: [label] }]);
  const after = mapString((await seatMap(ev.id, tt.id)).items);
  if (res.status === 201) {
    // A look-alike that folds onto a real seat.
    note(`order: ${name} (${JSON.stringify(label).slice(0, 40)}) was ACCEPTED and holds ${JSON.stringify(res.body.order.items[0].seats)}`);
    const okForm = typeof label === 'string' && LABEL_RULE.test(label);
    check(`order: ${name} must be 400 (unknown label) or match a real seat exactly ignoring ASCII case`, okForm, `${show(res)}`);
    await api('POST', `/api/orders/${res.body.order.id}/cancel`, { token: buyer.token });
  } else {
    check(`order: ${name} -> ${res.status}`, res.status === 400 && errorShape(res) && res.body.error.code === 'validation_error', show(res));
  }
  if (after !== before) {
    check(`order: ${name} left the seat map unchanged`, false, `before ${before} after ${after}`);
  }
}
for (const [name, seats] of [['empty seats list', []], ['seats string', 'A1'], ['seats object', { label: 'A1' }], ['seats null', null], ['nested list', [['A1']]], ['same seat twice', ['A1', 'A1']], ['same seat twice, case differs', ['A1', 'a1']]]) {
  const res = await order(buyer.token, ev.id, [{ ticket_type_id: tt.id, seats }]);
  check(`order: ${name} -> 400 validation_error`, res.status === 400 && res.body?.error?.code === 'validation_error', show(res));
  if (res.status === 201) await api('POST', `/api/orders/${res.body.order.id}/cancel`, { token: buyer.token });
}
{
  const res = await order(buyer.token, ev.id, [{ ticket_type_id: tt.id, seats: ['b-3'] }]);
  const ok = res.status === 201 && res.body.order.items[0].seats?.[0] === 'B-3';
  check('order: lower-case of "B-3" matches and responses use the created label', ok, show(res));
  if (res.status === 201) await api('POST', `/api/orders/${res.body.order.id}/cancel`, { token: buyer.token });
}
const final = mapString((await seatMap(ev.id, tt.id)).items);
check('order: seat map back to all available after the odd-label run', final === before, `before ${before} after ${final}`);
void o2;
summary('seats-1-labels');
