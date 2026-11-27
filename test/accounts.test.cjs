const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { readAccounts, visibleAccounts } = require('../src/accounts.cjs');
const { parseTool } = require('../src/protocol.cjs');

function fixture(t, settings) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'duet-accounts-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  if (settings) fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify(settings));
  return directory;
}

test('a fresh profile opens one account with agent access off', t => {
  const setup = readAccounts(fixture(t));
  assert.equal(setup.selected, 'a');
  assert.equal(setup.mode, 'single');
  assert.deepEqual(setup.accounts.map(({ id, label, agentEnabled }) => [id, label, agentEnabled]), [['a', 'Account 1', false]]);
});

test('an upgrade preserves the configured IDs, labels, agent switches and layout', t => {
  const setup = readAccounts(fixture(t, { labels: ['Personal', 'Work'], agentEnabled: [true, false], selected: 'b', mode: 'split' }));
  assert.equal(setup.selected, 'b');
  assert.equal(setup.mode, 'split');
  assert.deepEqual(setup.accounts.map(({ id, label, agentEnabled }) => [id, label, agentEnabled]), [['a', 'Personal', true], ['b', 'Work', false]]);
});

test('a pre-settings profile can retain its original second partition', t => {
  const directory = fixture(t);
  fs.mkdirSync(path.join(directory, 'Partitions', 'duet-b'), { recursive: true });
  assert.deepEqual(readAccounts(directory).accounts.map(a => a.id), ['a', 'b']);
});

test('all four accounts persist and split always includes the selected account', t => {
  const { accounts, selected } = readAccounts(fixture(t, { labels: ['One', 'Two', 'Three', 'Four'], agentEnabled: [false, false, false, true], selected: 'd' }));
  assert.equal(selected, 'd');
  assert.equal(accounts[3].agentEnabled, true);
  assert.deepEqual(visibleAccounts(accounts, 'd', 'split').map(a => a.id), ['c', 'd']);
  assert.deepEqual(visibleAccounts(accounts.slice(0, 3), 'c', 'split').map(a => a.id), ['b', 'c']);
  assert.equal(parseTool('account_status', { account: 'd' }).account, 'd');
  assert.throws(() => parseTool('account_status', { account: 'e' }));
});
