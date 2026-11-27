// Cases found in the independent review of the babysit watches (27-Nov-2026).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AgentService } = require('../src/agent-service.cjs');

const old = () => Math.floor(Date.now() / 1000) - 600;
function service(messages, { gate, pageSize = 100, enabled = true } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'duet-review-'));
  const accounts = [{ id: 'a', agentEnabled: enabled, status: 'Linked', view: { webContents: {} } }, { id: 'b', agentEnabled: true, status: 'Linked', view: { webContents: {} } }];
  const notes = [];
  const runtime = { call: async (_wc, action, args) => {
    if (action === 'get_messages') {
      if (gate) await gate.promise;
      const from = args.after ? messages.find(x => x.id === args.after).order : 0;
      const rest = messages.filter(m => m.order > from);
      const page = rest.slice(0, Math.min(args.limit || 50, pageSize));
      return { messages: page, newestMessageId: messages.at(-1).id, mayHaveMore: rest.length > page.length };
    }
    if (action === 'chat_activity') return { chats: args.chatIds.map(id => ({ requestedId: id, id, title: 'Ana' })) };
    if (action === 'send_text') return { messageId: 'x' };
    return {};
  } };
  const s = new AgentService({ directory, accounts, runtime, dom: async () => ({}), assertAccess: () => {}, changed: () => {}, notify: n => notes.push(n) });
  return { s, notes, a: accounts[0], directory, accounts };
}
const deferred = () => { let resolve; const promise = new Promise(r => (resolve = r)); return { promise, resolve }; };
const base = { account: 'a', chatId: '1@lid', label: 'x', goal: 'g', instruction: 'brief' };

test('a watch stopped while a check is in flight stays stopped', async () => {
  const messages = [{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }];
  const { s, a, notes } = service(messages);
  const w = await s.dispatch('watch_replies', { ...base, onReply: 'launch_only' });
  const gate = deferred(); s.runtime.call = (orig => async (wc, action, args) => { if (action === 'get_messages') await gate.promise; return orig(wc, action, args); })(s.runtime.call);
  messages.push({ id: 'm2', order: 2, fromMe: false, type: 'chat', text: 'hi', timestamp: old() });
  const check = s.checkWatches(a);
  s.stopWatch(w.id);
  gate.resolve(); await check;
  const stored = s.store.data.watches[0];
  assert.equal(stored.status, 'cancelled');
  assert.equal(stored.launchedAt, undefined);
  assert.equal(notes.length, 0);
});

test('a lost wait response is replayed, not skipped; ack keeps watching', async () => {
  const messages = [{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }, { id: 'm2', order: 2, fromMe: false, type: 'chat', text: 'yes', timestamp: old() }];
  const { s, a } = service(messages);
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1' });
  await s.checkWatches(a);
  const first = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  assert.equal(first.status, 'delivered'); assert.equal(first.rounds, 1);
  // The response never reached the agent; the CLI retries the same call.
  const retry = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  assert.equal(retry.status, 'delivered');
  assert.deepEqual(retry.replies.map(r => r.id), ['m2']);
  // A wrong ack does nothing; the right one re-arms, and repeating it is harmless.
  await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, ack: 7 });
  assert.equal(s.store.data.watches[0].status, 'delivered');
  const armed = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, ack: 1 });
  assert.equal(armed.status, 'active'); assert.equal(armed.after, 'm2');
  await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, ack: 1 });
  assert.equal(s.store.data.watches[0].after, 'm2');
});

test('watches expire on time even when the account is off or WhatsApp is down, and wait_watch enforces the deadline', async () => {
  const { s } = service([{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }]);
  const w = await s.dispatch('watch_replies', base);
  s.accounts[0].agentEnabled = false;
  s.store.data.watches[0].expiresAt = new Date(Date.now() - 1000).toISOString();
  s.expireWatches();
  assert.equal(s.store.data.watches[0].status, 'expired');
  s.accounts[0].agentEnabled = true;
  const w2 = await s.dispatch('watch_replies', { ...base, chatId: '2@lid', after: 'm1' });
  Object.assign(s.store.data.watches[1], { status: 'replied', replies: [{ id: 'm9' }], expiresAt: new Date(Date.now() - 1000).toISOString() });
  const got = await s.dispatch('wait_watch', { account: 'a', watchId: w2.id, waitSeconds: 1 });
  assert.equal(got.status, 'expired');
  assert.ok(w);
});

test('one failing chat does not stop checks of the others', async () => {
  const messages = [{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }, { id: 'm2', order: 2, fromMe: false, type: 'chat', text: 'yo', timestamp: old() }];
  const { s, a } = service(messages);
  await s.dispatch('watch_replies', { ...base, chatId: 'bad@lid', after: 'm1' });
  await s.dispatch('watch_replies', { ...base, chatId: 'good@lid', after: 'm1' });
  const orig = s.runtime.call;
  s.runtime.call = async (wc, action, args) => { if (action === 'get_messages' && args.chatId === 'bad@lid') throw new Error('boom'); return orig(wc, action, args); };
  await s.checkWatches(a);
  assert.match(s.store.data.watches[0].checkError, /boom/);
  assert.equal(s.store.data.watches[1].status, 'replied');
});

test('the quiet window reads every page of a long burst', async () => {
  const now = Math.floor(Date.now() / 1000);
  const messages = [{ id: 'm0', order: 0, fromMe: true, type: 'chat', timestamp: old() }];
  for (let i = 1; i <= 5; i++) messages.push({ id: `m${i}`, order: i, fromMe: false, type: 'chat', text: `${i}`, timestamp: i < 5 ? old() : now });
  const { s, a } = service(messages, { pageSize: 2 });
  await s.dispatch('watch_replies', { ...base, after: 'm0' });
  await s.checkWatches(a);
  assert.equal(s.store.data.watches[0].status, 'active', 'the newest message, on the last page, is still fresh');
  assert.equal(s.store.data.watches[0].incoming, 5);
});

test('messages without timestamps wait for the quiet window from when Duet first saw them', async () => {
  const messages = [{ id: 'm1', order: 1, fromMe: true, type: 'chat' }, { id: 'm2', order: 2, fromMe: false, type: 'chat', text: 'hm' }];
  const { s, a } = service(messages);
  await s.dispatch('watch_replies', { ...base, after: 'm1' });
  await s.checkWatches(a);
  assert.equal(s.store.data.watches[0].status, 'active');
  s.store.data.watches[0].incomingChangedAt = new Date(Date.now() - 60000).toISOString(); s.store.data.watches[0].checkedAt = null;
  await s.checkWatches(a);
  assert.equal(s.store.data.watches[0].status, 'replied');
});

test('wake_only notifies once per round, again after re-arming', async () => {
  const messages = [{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }, { id: 'm2', order: 2, fromMe: false, type: 'chat', text: 'a', timestamp: old() }];
  const { s, a, notes } = service(messages);
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1', onReply: 'wake_only' });
  await s.checkWatches(a); await s.checkWatches(a);
  assert.equal(notes.length, 1);
  s.store.data.watches[0].waiterSeenAt = null;
  await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, ack: 1 });
  s.store.data.watches[0].waiterSeenAt = null;
  messages.push({ id: 'm3', order: 3, fromMe: false, type: 'chat', text: 'b', timestamp: old() });
  await s.checkWatches(a); await s.checkWatches(a);
  assert.equal(notes.length, 2);
});

test('duplicate live watches from older versions are reduced to the newest, and replace closes them all', async () => {
  const { s, directory } = service([{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }]);
  const future = new Date(Date.now() + 3600e3).toISOString();
  s.store.data.watches.push({ id: 'w1', account: 'a', chatId: '1@lid', status: 'active', created: '2026-01-01', expiresAt: future, replies: [] }, { id: 'w2', account: 'a', chatId: '1@lid', status: 'active', created: '2026-01-02', expiresAt: future, replies: [] });
  s.store.save();
  const again = new AgentService({ directory, accounts: s.accounts, runtime: s.runtime, dom: async () => ({}), assertAccess: () => {}, changed: () => {} });
  assert.deepEqual(again.store.data.watches.map(w => w.status), ['cancelled', 'active']);
  await again.dispatch('watch_replies', { ...base, replace: true });
  assert.equal(again.store.data.watches.filter(w => ['active', 'replied', 'delivered', 'launched'].includes(w.status)).length, 1);
});

test('retention never drops a live watch, and the drawer shows every live one', async () => {
  const { s } = service([{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }]);
  const live = await s.dispatch('watch_replies', base);
  for (let i = 0; i < 250; i++) s.store.data.watches.push({ id: `old${i}`, account: 'a', chatId: `${i}@lid`, status: 'ended', created: new Date().toISOString(), endedAt: new Date().toISOString(), expiresAt: new Date().toISOString(), replies: [] });
  s.trimWatches();
  assert.ok(s.store.data.watches.some(w => w.id === live.id));
  assert.ok(s.activity().watches.some(w => w.id === live.id));
});

test('hiding an action hides only that account\'s action', async () => {
  const { s } = service([{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }]);
  await s.dispatch('send_text', { account: 'a', chatId: '1@lid', text: 'A', idempotencyKey: 'same' });
  await s.dispatch('send_text', { account: 'b', chatId: '1@lid', text: 'B', idempotencyKey: 'same' });
  const b = s.activity().actions.find(o => o.account === 'b');
  s.hideActivity('action', b.id);
  assert.deepEqual(s.activity().actions.map(o => o.account), ['a']);
});
