// Cases found in the second independent review of the babysit watches (27-Nov-2026).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AgentService } = require('../src/agent-service.cjs');

const old = () => Math.floor(Date.now() / 1000) - 600;
const sleep = ms => new Promise(r => setTimeout(r, ms));
function service(messages, { pageSize = 100 } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'duet-review2-'));
  const accounts = [{ id: 'a', agentEnabled: true, status: 'Linked', view: { webContents: {} } }, { id: 'b', agentEnabled: true, status: 'Linked', view: { webContents: {} } }];
  const notes = [];
  const runtime = { call: async (_wc, action, args) => {
    if (action === 'get_messages') {
      const from = args.after ? messages.find(x => x.id === args.after).order : -1;
      const rest = messages.filter(m => m.order > from);
      const page = rest.slice(0, Math.min(args.limit || 50, pageSize));
      return { messages: page, newestMessageId: messages.at(-1).id, mayHaveMore: rest.length > page.length };
    }
    if (action === 'chat_activity') return { chats: args.chatIds.map(id => ({ requestedId: id, id, title: 'Ana' })) };
    if (action === 'send_text') return { messageId: 'x' };
    return {};
  } };
  // Like the app: a switched-off account refuses agent calls.
  const assertAccess = a => { if (a && !a.agentEnabled) throw new Error('MCP access is disabled for this account.'); };
  const s = new AgentService({ directory, accounts, runtime, dom: async () => ({}), assertAccess, changed: () => {}, notify: n => notes.push(n) });
  return { s, notes, a: accounts[0], directory };
}
const base = { account: 'a', chatId: '1@lid', label: 'x', goal: 'g', instruction: 'brief' };
const msgs = () => [{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }, { id: 'm2', order: 2, fromMe: false, type: 'chat', text: 'one', timestamp: old() }];

test('rounds only go up: a stale ack after a failed launch cannot erase a newer batch', async () => {
  const messages = msgs();
  const { s, a } = service(messages);
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1' });
  await s.checkWatches(a);
  assert.equal((await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 })).rounds, 1);
  await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, ack: 1 });
  messages.push({ id: 'm3', order: 3, fromMe: false, type: 'chat', text: 'two', timestamp: old() });
  s.store.data.watches[0].checkedAt = null; await s.checkWatches(a);
  s.store.data.watches[0].waiterSeenAt = null; s.store.data.watches[0].repliedAt = new Date(Date.now() - 130000).toISOString();
  await s.checkWatches(a); // launch fails: no launcher configured
  assert.equal(s.store.data.watches[0].status, 'replied');
  assert.equal(s.store.data.watches[0].rounds, 1);
  const got = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  assert.equal(got.rounds, 2);
  await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, ack: 1 }); // stale
  assert.equal(s.store.data.watches[0].status, 'delivered');
  assert.deepEqual(s.store.data.watches[0].replies.map(r => r.id), ['m3']);
});

test('a reply that lands during the last second of a wait is claimed once, as a real delivery', async () => {
  const { s } = service(msgs());
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1' });
  setTimeout(() => Object.assign(s.store.data.watches[0], { status: 'replied', replies: [{ id: 'm2' }], repliedAt: new Date().toISOString() }), 600);
  const got = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  assert.equal(got.status, 'delivered'); assert.equal(got.rounds, 1);
  const again = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  assert.equal(again.rounds, 1, 'a retry replays the same round');
});

test('a wait in progress stops handing out replies once access is switched off', async () => {
  const { s, a } = service(msgs());
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1' });
  const waiting = s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 3 });
  await sleep(300);
  a.agentEnabled = false;
  Object.assign(s.store.data.watches[0], { status: 'replied', replies: [{ id: 'm2' }] });
  await assert.rejects(waiting, /access/i);
  assert.equal(s.store.data.watches[0].status, 'replied');
});

test('a caller that went away does not consume the batch', async () => {
  const { s } = service(msgs());
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1' });
  Object.assign(s.store.data.watches[0], { status: 'replied', replies: [{ id: 'm2' }] });
  await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 }, () => true);
  assert.equal(s.store.data.watches[0].status, 'replied');
});

test('a delivered round is replayed only to its own session unless another takes it over', async () => {
  const { s, a } = service(msgs());
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1' });
  await s.checkWatches(a);
  const x = { app: 'claude', sessionName: 'X', sessionId: 'local_00000000-0000-4000-8000-00000000000a' };
  const y = { app: 'codex', sessionName: 'Y', sessionId: '00000000-0000-4000-8000-00000000000b' };
  assert.equal((await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, owner: x })).replies.length, 1);
  assert.equal((await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, owner: x })).replies.length, 1);
  const other = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, owner: y });
  assert.equal(other.replies.length, 0); assert.match(other.note, /takeover/);
  const taken = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, owner: y, takeover: true });
  assert.equal(taken.replies.length, 1); assert.equal(s.store.data.watches[0].claim.by, y.sessionId);
});

test('launch_only launches even with a session waiting, and the waiter can still take the batch if the launch fails', async () => {
  const { s, a } = service(msgs());
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1', onReply: 'launch_only' });
  Object.assign(s.store.data.watches[0], { status: 'replied', replies: [{ id: 'm2' }], repliedAt: new Date().toISOString(), waiterSeenAt: new Date().toISOString() });
  assert.equal((await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 })).status, 'replied', 'waiters do not take a launch_only batch first');
  await s.checkWatches(a);
  assert.match(s.store.data.watches[0].launchError, /No agent launcher/);
  assert.equal((await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 })).status, 'delivered');
});

test('more messages than Duet can read in one pass wait for the 3-minute cap', async () => {
  const messages = [{ id: 'm0', order: 0, fromMe: true, type: 'chat', timestamp: old() }];
  for (let i = 1; i <= 1001; i++) messages.push({ id: `m${i}`, order: i, fromMe: false, type: 'chat', text: 'x', timestamp: i < 1001 ? old() : Math.floor(Date.now() / 1000) });
  const { s, a } = service(messages);
  await s.dispatch('watch_replies', { ...base, after: 'm0' });
  await s.checkWatches(a);
  assert.equal(s.store.data.watches[0].status, 'active');
  s.store.data.watches[0].incomingSince = new Date(Date.now() - 200000).toISOString(); s.store.data.watches[0].checkedAt = null;
  await s.checkWatches(a);
  assert.equal(s.store.data.watches[0].status, 'replied', 'the 3-minute cap fires');
  assert.equal(s.store.data.watches[0].replies.length, 1001, 'nothing was lost between passes');
});

test('start-up repair ends an expired newer duplicate instead of the valid older watch', async () => {
  const { s, directory } = service(msgs());
  s.store.data.watches.push(
    { id: 'old', account: 'a', chatId: '1@lid', status: 'active', created: '2026-01-01', expiresAt: new Date(Date.now() + 3600e3).toISOString(), replies: [] },
    { id: 'new', account: 'a', chatId: '1@lid', status: 'active', created: '2026-01-02', expiresAt: new Date(Date.now() - 3600e3).toISOString(), replies: [] });
  s.store.save();
  const again = new AgentService({ directory, accounts: s.accounts, runtime: s.runtime, dom: async () => ({}), assertAccess: () => {}, changed: () => {} });
  assert.deepEqual(again.store.data.watches.map(w => [w.id, w.status]), [['old', 'active'], ['new', 'expired']]);
});

test('end_watch on a watch past its time records it as expired', async () => {
  const { s } = service(msgs());
  const w = await s.dispatch('watch_replies', base);
  s.store.data.watches[0].expiresAt = new Date(Date.now() - 1000).toISOString();
  assert.equal((await s.dispatch('end_watch', { account: 'a', watchId: w.id, outcome: 'done' })).status, 'expired');
});

test('an unresolved action on one account is never pushed out by many on the other', async () => {
  const { s } = service(msgs());
  for (let i = 0; i < 25; i++) await s.dispatch('send_text', { account: 'a', chatId: '1@lid', text: `t${i}`, idempotencyKey: `k${i}` });
  s.store.data.operations['b:stuck'] = { account: 'b', key: 'stuck', tool: 'send_text', status: 'uncertain', at: new Date().toISOString(), by: 'agent' };
  const actions = s.activity().actions;
  assert.ok(actions.some(o => o.id === 'b:stuck'));
  assert.equal(actions.filter(o => o.account === 'a').length, 20);
});

// Third review (same day).
test('only the session holding a round can acknowledge or replay it', async () => {
  const { s, a } = service(msgs());
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1' });
  await s.checkWatches(a);
  await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, claimant: 'session-x' });
  await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, claimant: 'session-y', ack: 1 });
  assert.equal(s.store.data.watches[0].status, 'delivered', 'another session cannot clear it');
  assert.equal(s.store.data.watches[0].replies.length, 1);
  assert.equal((await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 })).replies.length, 0, 'no replay to a caller without an ID');
  const own = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, claimant: 'session-x', ack: 1 });
  assert.equal(own.status, 'active');
});

test('a round claimed without an ID is not replayed to a named session', async () => {
  const { s, a } = service(msgs());
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1' });
  await s.checkWatches(a);
  await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  assert.equal((await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, claimant: 'session-x' })).replies.length, 0);
});

test('a launch_only wait that times out shows no replies', async () => {
  const { s } = service(msgs());
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1', onReply: 'launch_only' });
  Object.assign(s.store.data.watches[0], { status: 'replied', replies: [{ id: 'm2', text: 'secret' }] });
  const got = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  assert.equal(got.status, 'replied'); assert.equal(got.replies.length, 0);
});

test('a launch error that arrives after the watch was stopped does not revive it', async () => {
  const { s, a, directory } = service(msgs());
  fs.writeFileSync(path.join(directory, 'agent-launch.json'), JSON.stringify({ command: os.tmpdir() })); // exists, cannot run: fails asynchronously
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1', onReply: 'launch_only' });
  await s.checkWatches(a);
  assert.equal(s.store.data.watches[0].status, 'launching');
  s.stopWatch(w.id);
  await sleep(300);
  assert.equal(s.store.data.watches[0].status, 'cancelled');
});

test('a reply after a long run of outgoing messages is still found', async () => {
  const messages = [{ id: 'm0', order: 0, fromMe: true, type: 'chat', timestamp: old() }];
  for (let i = 1; i <= 1000; i++) messages.push({ id: `m${i}`, order: i, fromMe: true, type: 'chat', text: 'me', timestamp: old() });
  messages.push({ id: 'm1001', order: 1001, fromMe: false, type: 'chat', text: 'finally', timestamp: old() });
  const { s, a } = service(messages);
  await s.dispatch('watch_replies', { ...base, after: 'm0' });
  await s.checkWatches(a);
  s.store.data.watches[0].checkedAt = null; await s.checkWatches(a);
  assert.equal(s.store.data.watches[0].status, 'replied');
  assert.deepEqual(s.store.data.watches[0].replies.map(r => r.id), ['m1001']);
});

// Fourth review (same day).
test('a delivered round from before claims existed is held by "no ID" until taken over', async () => {
  const { s, directory } = service(msgs());
  s.store.data.watches.push({ id: '11111111-1111-4111-8111-111111111111', account: 'a', chatId: '9@lid', status: 'delivered', rounds: 1, replies: [{ id: 'm2', text: 'old' }], created: '2026-01-01', expiresAt: new Date(Date.now() + 3600e3).toISOString() });
  s.store.save();
  const again = new AgentService({ directory, accounts: s.accounts, runtime: s.runtime, dom: async () => ({}), assertAccess: () => {}, changed: () => {} });
  const id = '11111111-1111-4111-8111-111111111111';
  assert.equal((await again.dispatch('wait_watch', { account: 'a', watchId: id, waitSeconds: 1, claimant: 'x' })).replies.length, 0);
  assert.equal((await again.dispatch('wait_watch', { account: 'a', watchId: id, waitSeconds: 1, claimant: 'y' })).replies.length, 0);
  assert.equal((await again.dispatch('wait_watch', { account: 'a', watchId: id, waitSeconds: 1, claimant: 'x', takeover: true })).replies.length, 1);
  assert.equal((await again.dispatch('wait_watch', { account: 'a', watchId: id, waitSeconds: 1, claimant: 'y' })).replies.length, 0, 'now held by x');
});

test('a status-only answer never carries message text, and a stopped watch keeps none', async () => {
  const messages = [{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }, { id: 'm2', order: 2, fromMe: false, type: 'chat', text: 'private', timestamp: Math.floor(Date.now() / 1000) }];
  const { s, a } = service(messages);
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1' });
  await s.checkWatches(a); // m2 is buffered during the quiet window
  const got = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  assert.equal(JSON.stringify(got).includes('private'), false);
  s.stopWatch(w.id);
  assert.deepEqual(s.store.data.watches[0].pending, []);
});

test('taking over a round from the agent Duet started hands it over as a delivery', async () => {
  const { s } = service(msgs());
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1' });
  Object.assign(s.store.data.watches[0], { status: 'launched', rounds: 1, claim: { round: 1, by: 'launch-abc' }, replies: [{ id: 'm2', text: 'one' }], pid: 999999, launchedAt: new Date().toISOString() });
  const got = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, claimant: 'me', takeover: true });
  assert.equal(got.status, 'delivered'); assert.equal(got.replies.length, 1);
  assert.equal((await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, claimant: 'launch-abc', ack: 1 })).status, 'delivered', 'the old holder can no longer acknowledge');
});

test('a message deleted during the quiet window is not handed over', async () => {
  const fresh = Math.floor(Date.now() / 1000);
  const messages = [{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }, { id: 'm2', order: 2, fromMe: false, type: 'chat', text: 'oops', timestamp: fresh }, { id: 'm3', order: 3, fromMe: false, type: 'chat', text: 'real', timestamp: fresh }];
  const { s, a } = service(messages);
  await s.dispatch('watch_replies', { ...base, after: 'm1' });
  await s.checkWatches(a);
  Object.assign(messages[1], { type: 'revoked', text: null });
  messages[2].text = 'real (edited)';
  for (const m of s.store.data.watches[0].pending) m.timestamp = old(); // time passes
  s.store.data.watches[0].checkedAt = null;
  await s.checkWatches(a);
  assert.deepEqual(s.store.data.watches[0].replies.map(r => [r.id, r.text]), [['m3', 'real (edited)']]);
});

// Fifth review (same day).
test('a pending message that is gone on a complete re-read is dropped, not delivered from the buffer', async () => {
  const fresh = Math.floor(Date.now() / 1000);
  const messages = [{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }, { id: 'm2', order: 2, fromMe: false, type: 'chat', text: 'gone', timestamp: fresh }, { id: 'm3', order: 3, fromMe: false, type: 'chat', text: 'kept', timestamp: fresh }];
  const { s, a } = service(messages);
  await s.dispatch('watch_replies', { ...base, after: 'm1' });
  await s.checkWatches(a);
  messages.splice(1, 1); // m2 disappears from history entirely
  for (const m of s.store.data.watches[0].pending) m.timestamp = old();
  s.store.data.watches[0].checkedAt = null;
  await s.checkWatches(a);
  assert.deepEqual(s.store.data.watches[0].replies.map(r => r.id), ['m3']);
  assert.equal(s.store.data.watches[0].partial, false);
});

test('when the re-read fails, buffered replies are handed over marked unverified', async () => {
  const fresh = Math.floor(Date.now() / 1000);
  const messages = [{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }, { id: 'm2', order: 2, fromMe: false, type: 'chat', text: 'hi', timestamp: fresh }];
  const { s, a } = service(messages);
  await s.dispatch('watch_replies', { ...base, after: 'm1' });
  await s.checkWatches(a);
  for (const m of s.store.data.watches[0].pending) m.timestamp = old();
  s.store.data.watches[0].checkedAt = null;
  const orig = s.runtime.call; let calls = 0;
  s.runtime.call = async (wc, action, args) => { if (action === 'get_messages' && ++calls === 2) throw new Error('flaky'); return orig(wc, action, args); };
  await s.checkWatches(a);
  assert.equal(s.store.data.watches[0].status, 'replied');
  assert.equal(s.store.data.watches[0].replies[0].unverified, true);
  assert.equal(s.store.data.watches[0].partial, true);
});
