const fs = require('node:fs');
const path = require('node:path');

const accountIds = Object.freeze(['a', 'b', 'c', 'd']);

function accountSlot(id, label, enabled) {
  return {
    id, label: typeof label === 'string' && label.trim() ? label.slice(0, 28) : `Account ${accountIds.indexOf(id) + 1}`,
    agentEnabled: enabled === true, status: 'Loading', view: null, currentChat: null, integrationError: null
  };
}

function readAccounts(directory) {
  let saved;
  try { saved = JSON.parse(fs.readFileSync(path.join(directory, 'settings.json'), 'utf8')); } catch {}
  const labels = Array.isArray(saved?.labels) ? saved.labels : [];
  const enabled = Array.isArray(saved?.agentEnabled) ? saved.agentEnabled : [];
  // An older install could have created its second partition before it saved any preferences.
  const legacyCount = !labels.length && fs.existsSync(path.join(directory, 'Partitions', 'duet-b')) ? 2 : 1;
  const count = Math.max(legacyCount, labels.length, enabled.length, accountIds.indexOf(saved?.selected) + 1);
  const accounts = accountIds.slice(0, count).map((id, index) => accountSlot(id, labels[index], enabled[index]));
  const selected = accounts.some(a => a.id === saved?.selected) ? saved.selected : accounts[0].id;
  return {
    accounts, selected, mode: accounts.length > 1 && saved?.mode === 'split' ? 'split' : 'single',
    railCollapsed: saved?.railCollapsed === true
  };
}

function visibleAccounts(accounts, selected, mode) {
  const selectedIndex = Math.max(0, accounts.findIndex(a => a.id === selected));
  if (mode !== 'split' || accounts.length < 2) return [accounts[selectedIndex]];
  const first = Math.min(selectedIndex - selectedIndex % 2, accounts.length - 2);
  return accounts.slice(first, first + 2);
}

module.exports = { accountIds, accountSlot, readAccounts, visibleAccounts };
