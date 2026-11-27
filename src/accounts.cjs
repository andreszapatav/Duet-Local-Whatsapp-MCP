const fs = require('node:fs');
const path = require('node:path');

const accountIds = Object.freeze(['a', 'b', 'c', 'd']);
const accountLimit = accountIds.length;
const accountIdPattern = /^(?:[a-d]|account-(?:[5-9]|[1-9]\d{1,14}))$/;

function accountOrdinal(id) {
  return accountIds.includes(id) ? accountIds.indexOf(id) + 1 : Number(id.slice('account-'.length));
}

function accountId(ordinal) {
  if (!Number.isInteger(ordinal) || ordinal < 1 || ordinal >= 1e15) throw new Error('No account identifiers are available.');
  return accountIds[ordinal - 1] || `account-${ordinal}`;
}

function accountSlot(id, label, enabled) {
  return {
    id, label: typeof label === 'string' && label.trim() ? label.slice(0, 28) : `Account ${accountOrdinal(id)}`,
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
  const records = Array.isArray(saved?.accounts) ? saved.accounts : accountIds.slice(0, count).map((id, index) => ({ id, label: labels[index], agentEnabled: enabled[index] }));
  const accounts = [];
  for (const record of records) {
    if (typeof record?.id !== 'string' || !accountIdPattern.test(record.id) || accounts.some(a => a.id === record.id)) continue;
    accounts.push(accountSlot(record.id, record.label, record.agentEnabled));
    if (accounts.length === accountLimit) break;
  }
  const selected = accounts.some(a => a.id === saved?.selected) ? saved.selected : accounts[0]?.id ?? null;
  const savedOrdinal = Number.isSafeInteger(saved?.nextAccountOrdinal) ? saved.nextAccountOrdinal : 1;
  return {
    accounts, selected, nextAccountOrdinal: Math.max(savedOrdinal, ...accounts.map(a => accountOrdinal(a.id) + 1), 1),
    mode: accounts.length > 1 && saved?.mode === 'split' ? 'split' : 'single',
    railCollapsed: saved?.railCollapsed === true
  };
}

function visibleAccounts(accounts, selected, mode) {
  if (!accounts.length) return [];
  const selectedIndex = Math.max(0, accounts.findIndex(a => a.id === selected));
  if (mode !== 'split' || accounts.length < 2) return [accounts[selectedIndex]];
  const first = Math.min(selectedIndex - selectedIndex % 2, accounts.length - 2);
  return accounts.slice(first, first + 2);
}

module.exports = { accountIds, accountLimit, accountId, accountIdPattern, accountSlot, readAccounts, visibleAccounts };
