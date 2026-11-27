const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AgentService } = require('../src/agent-service.cjs');

function service(messages) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'duet-watch-'));
  const accounts = [{ id: 'a', agentEnabled: true, status: 'Linked', view: { webContents: {} } }];
  const runtime = { call: async (_wc, action, args) => {
    if (action === 'get_messages') return { messages: messages.filter(m => !args.after || m.order > messages.find(x => x.id === args.after).order), newestMessageId: messages.at(-1).id };
    return { events: [], boot: 'x', oldestSequence: 1 };
  } };
  return { directory, s: new AgentService({ directory, accounts, runtime, dom: async () => ({}), assertAccess: () => {}, changed: () => {} }) };
}

test('a watch wakes a waiting agent on a reply and never launches', async () => {
  const messages = [{ id: 'm1', order: 1, fromMe: true, type: 'chat', text: 'hola' }];
  const { s } = service(messages);
  const w = await s.dispatch('watch_replies', { account: 'a', chatId: '1@g.us', label: 'test', instruction: 'brief', quietSeconds: 0 });
  assert.equal(w.after, 'm1');
  await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  await s.checkWatches(s.accounts[0]);
  assert.equal(s.store.data.watches[0].status, 'active');
  messages.push({ id: 'm2', order: 2, fromMe: false, type: 'chat', text: '2.40 m' });
  s.store.data.watches[0].checkedAt = null;
  await s.checkWatches(s.accounts[0]);
  assert.equal(s.store.data.watches[0].status, 'replied');
  const got = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  assert.equal(got.status, 'delivered');
  assert.equal(got.replies[0].text, '2.40 m');
});

test('a reply with nobody waiting records a launch failure when no launcher is configured', async () => {
  const messages = [{ id: 'm1', order: 1, fromMe: true, type: 'chat', text: 'hola' }, { id: 'm2', order: 2, fromMe: false, type: 'chat', text: 'ok' }];
  const { s } = service(messages);
  const w = await s.dispatch('watch_replies', { account: 'a', chatId: '1@g.us', after: 'm1', label: 'test', instruction: 'brief', quietSeconds: 0 });
  await s.checkWatches(s.accounts[0]);
  s.store.data.watches[0].repliedAt = new Date(Date.now() - 130000).toISOString();
  await s.checkWatches(s.accounts[0]);
  const stored = s.store.data.watches.find(x => x.id === w.id);
  // The batch stays with the watch for whoever waits next, and the user is told.
  assert.equal(stored.status, 'replied');
  assert.match(stored.launchError, /No agent launcher configured/);
  assert.equal(s.watchView(stored).needsYou, true);
  const got = await s.dispatch('wait_watch', { account: 'a', watchId: w.id, waitSeconds: 1 });
  assert.equal(got.status, 'delivered');
  assert.equal(got.replies[0].id, 'm2');
});
