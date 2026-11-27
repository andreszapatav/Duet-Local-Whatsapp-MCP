const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AgentService, ownerLink } = require('../src/agent-service.cjs');

// A fake WhatsApp: messages are ordered by `order`; timestamps are in seconds like WhatsApp's.
function service(messages) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'duet-babysit-'));
  const accounts = [{ id: 'a', agentEnabled: true, status: 'Linked', view: { webContents: {} } }];
  const notes = [];
  const runtime = { call: async (_wc, action, args) => {
    if (action === 'get_messages') { const from = args.after ? messages.find(x => x.id === args.after).order : 0; return { messages: messages.filter(m => m.order > from), newestMessageId: messages.at(-1).id }; }
    if (action === 'chat_activity') return { chats: args.chatIds.map(id => ({ requestedId: id, id, title: 'Ana Example' })) };
    if (action === 'send_text') return { messageId: 'sent-1' };
    return { events: [], boot: 'x', oldestSequence: 1 };
  } };
  const s = new AgentService({ directory, accounts, runtime, dom: async () => ({}), assertAccess: () => {}, changed: () => {}, notify: n => notes.push(n) });
  return { s, notes, a: accounts[0] };
}
const owner = { app: 'claude', sessionName: 'Lake weekend', sessionId: 'local_00000000-0000-4000-8000-000000000000' };
const old = () => Math.floor(Date.now() / 1000) - 600;
const fresh = () => Math.floor(Date.now() / 1000);
const base = { account: 'a', chatId: '1@lid', label: 'lake', goal: 'Is Ana coming to the lake?', owner, instruction: 'brief' };

test('one watcher per chat; replace takes the watch over', async () => {
  const { s } = service([{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }]);
  const first = await s.dispatch('watch_replies', base);
  assert.equal(first.chatName, 'Ana Example');
  await assert.rejects(s.dispatch('watch_replies', base), /already watched by Claude · "Lake weekend"/);
  const second = await s.dispatch('watch_replies', { ...base, replace: true, owner: { app: 'codex', sessionName: 'Other' } });
  assert.equal(s.store.data.watches.find(w => w.id === first.id).status, 'cancelled');
  assert.match(s.store.data.watches.find(w => w.id === first.id).outcome, /Taken over by Codex/);
  assert.equal(second.status, 'active');
});

test('the quiet window waits until the person stops writing, then hands over every message', async () => {
  const messages = [{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }];
  const { s, a } = service(messages);
  const w = await s.dispatch('watch_replies', base);
  messages.push({ id: 'm2', order: 2, fromMe: false, type: 'chat', text: 'jaja sí', timestamp: fresh() });
  await s.checkWatches(a);
  assert.equal(s.store.data.watches[0].status, 'active');
  assert.equal(s.watchView(s.store.data.watches[0]).incoming, 1);
  messages.push({ id: 'm3', order: 3, fromMe: false, type: 'chat', text: 'llevo hamburguesas?', timestamp: old() + 500 });
  s.store.data.watches[0].pending[0].timestamp = old(); s.store.data.watches[0].checkedAt = null; // time passes
  await s.checkWatches(a);
  const stored = s.store.data.watches[0];
  assert.equal(stored.status, 'replied');
  assert.deepEqual(stored.replies.map(r => r.id), ['m2', 'm3']);
  const got = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  assert.equal(got.status, 'delivered');
});

test('waiting again keeps the same watch going after a reply, then end_watch records the outcome', async () => {
  const messages = [{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }, { id: 'm2', order: 2, fromMe: false, type: 'chat', text: 'sí voy', timestamp: old() }];
  const { s, a, notes } = service(messages);
  const w = await s.dispatch('watch_replies', { ...base, after: 'm1' });
  await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  await s.checkWatches(a);
  assert.equal((await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 })).status, 'delivered');
  // The agent answers, then waits again on the same watch.
  messages.push({ id: 'm3', order: 3, fromMe: true, type: 'chat', text: 'traes hamburguesas?', timestamp: old() });
  const again = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1, ack: 1 });
  assert.equal(again.status, 'active');
  assert.equal(again.after, 'm2');
  await s.checkWatches(a);
  assert.equal(s.store.data.watches[0].status, 'active', 'its own message is not a reply');
  messages.push({ id: 'm4', order: 4, fromMe: false, type: 'chat', text: 'va', timestamp: old() });
  s.store.data.watches[0].checkedAt = null;
  await s.checkWatches(a);
  const second = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  assert.equal(second.status, 'delivered');
  assert.deepEqual(second.replies.map(r => r.id), ['m4']);
  assert.equal(second.rounds, 2);
  const ended = await s.dispatch('end_watch', { account: 'a', watchId: w.id, outcome: 'Ana is coming and brings patties' });
  assert.equal(ended.status, 'ended');
  assert.equal(notes.at(-1).body, 'Ana is coming and brings patties');
  assert.equal(s.activity().watches[0].outcome, 'Ana is coming and brings patties');
  // A finished watch frees the chat for a new one.
  await s.dispatch('watch_replies', base);
});

test('a watch that runs out of time ends and tells the user', async () => {
  const { s, a, notes } = service([{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }]);
  await s.dispatch('watch_replies', { ...base, expiresMinutes: 5 });
  s.store.data.watches[0].expiresAt = new Date(Date.now() - 1000).toISOString();
  await s.checkWatches(a);
  assert.equal(s.store.data.watches[0].status, 'expired');
  assert.match(s.store.data.watches[0].outcome, /No reply/);
  assert.match(notes[0].title, /Watch ended: Ana/);
});

test('wake_only with nobody waiting asks the user once', async () => {
  const { s, a, notes } = service([{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }, { id: 'm2', order: 2, fromMe: false, type: 'chat', text: 'hey', timestamp: old() }]);
  await s.dispatch('watch_replies', { ...base, after: 'm1', onReply: 'wake_only' });
  await s.checkWatches(a); await s.checkWatches(a);
  assert.equal(notes.length, 1);
  const view = s.activity().watches[0];
  assert.equal(view.needsYou, true);
  assert.equal(view.waiting, false);
});

test('the activity view lists agent actions with what they were', async () => {
  const { s } = service([{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }]);
  await s.dispatch('send_text', { account: 'a', chatId: '1@lid', text: 'Hola Juli! Vienes al lago este finde?', idempotencyKey: 'lake-1' });
  await new Promise(r => setImmediate(r)); // the chat title is filled in after the write returns
  const [action] = s.activity().actions;
  assert.equal(action.status, 'completed');
  assert.equal(action.summary.chatName, 'Ana Example');
  assert.equal(action.summary.text, 'Hola Juli! Vienes al lago este finde?');
  assert.equal(action.messageId, 'sent-1');
  s.hideActivity('action', action.id);
  assert.equal(action.id, 'a:lake-1');
  assert.equal(s.activity().actions.length, 0);
});

test('session links only for known ID shapes', () => {
  assert.equal(ownerLink(owner), null, 'Claude desktop cannot open an existing session by link');
  assert.equal(ownerLink({ app: 'codex', sessionId: '019a7f3e-1111-7222-8333-944455556666' }), 'codex://threads/019a7f3e-1111-7222-8333-944455556666');
  assert.equal(ownerLink({ app: 'claude', sessionId: 'javascript:alert(1)' }), null);
  assert.equal(ownerLink({ app: 'other', sessionId: 'x' }), null);
});

test('a watch that ran out long ago ends quietly, dated when it really ended', async () => {
  const { s, a, notes } = service([{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }]);
  await s.dispatch('watch_replies', base);
  const past = new Date(Date.now() - 3 * 24 * 3600e3).toISOString();
  s.store.data.watches[0].expiresAt = past;
  await s.checkWatches(a);
  assert.equal(s.store.data.watches[0].status, 'expired');
  assert.equal(s.store.data.watches[0].endedAt, past);
  assert.equal(notes.length, 0);
  assert.equal(s.activity().watches.length, 0, 'not cluttering today');
});

test('an agent Duet started that exited ends the watch; a reply nobody came back for is marked idle', async () => {
  const { s, a } = service([{ id: 'm1', order: 1, fromMe: true, type: 'chat', timestamp: old() }]);
  await s.dispatch('watch_replies', base);
  Object.assign(s.store.data.watches[0], { status: 'launched', pid: 999999, launchedAt: new Date(Date.now() - 120000).toISOString() });
  s.expireWatches();
  assert.equal(s.store.data.watches[0].status, 'ended');
  await s.dispatch('watch_replies', { ...base, chatId: '2@lid' });
  Object.assign(s.store.data.watches[1], { status: 'delivered', deliveredAt: new Date(Date.now() - 3600e3).toISOString(), waiterSeenAt: new Date(Date.now() - 3600e3).toISOString() });
  assert.equal(s.watchView(s.store.data.watches[1]).idle, true);
});
