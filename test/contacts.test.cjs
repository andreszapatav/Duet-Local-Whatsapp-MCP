const test = require('node:test');
const assert = require('node:assert/strict');
const { wppAction } = require('../src/wpp-runtime.cjs');

const saves = [];
test.before(() => {
  globalThis.WPP = {
    isReady: true, on: () => {}, conn: { isMainReady: () => true },
    chat: { get: async id => id === '1@lid' ? { id: { _serialized: '1@lid' }, name: 'Juan', t: 1795470779, unreadCount: 1, lastReceivedKey: { _serialized: 'false_1@lid_ABC' } } : undefined },
    contact: {
      getPnLidEntry: async id => id === '1@lid' || id === '5215500000000@c.us' ? { lid: { _serialized: '1@lid' }, phoneNumber: { _serialized: '5215500000000@c.us' }, contact: { syncToAddressbook: false } } : {},
      get: async id => id === '5215500000000@c.us' ? { id: { _serialized: id }, pushname: 'Juan V', isMyContact: false } : undefined,
      queryWidExists: async id => id === '5215500000000@c.us' ? { wid: { _serialized: id }, lid: { _serialized: '1@lid' } } : null,
      save: async (id, firstName, options) => { saves.push({ id, firstName, options }); return { id: { _serialized: id }, name: `${firstName} ${options.lastName}`.trim(), isMyContact: true }; }
    },
    whatsapp: { Wid: class { constructor(v) { this._serialized = v; } } }
  };
});
test.after(() => { delete globalThis.WPP; });

test('chat_activity reports last message and time for each requested chat, and missing ones', async () => {
  const { chats } = await wppAction('chat_activity', { chatIds: ['1@lid', '2@lid', 'bad'] });
  assert.deepEqual(chats.map(c => [c.requestedId, c.lastMessage || null, c.timestamp || null, Boolean(c.missing), Boolean(c.error)]), [
    ['1@lid', 'false_1@lid_ABC', 1795470779, false, false], ['2@lid', null, null, true, false], ['bad', null, null, false, true]]);
});

test('save_contact dry run resolves the phone number for a LID and saves nothing', async () => {
  const plan = await wppAction('save_contact', { contactId: '1@lid', firstName: 'Juan', lastName: 'Vega', syncToPhone: true, dryRun: true });
  assert.equal(plan.phoneId, '5215500000000@c.us'); assert.equal(plan.lid, '1@lid'); assert.equal(plan.phone, '5215500000000');
  assert.deepEqual(plan.current, { name: null, shortName: null, pushname: 'Juan V', isMyContact: false, syncToAddressbook: false });
  assert.equal(plan.capability, true); assert.equal(plan.ready, true);
  assert.equal(saves.length, 0);
});

test('save_contact saves through WPP.contact.save with the phone ID and the sync option', async () => {
  const result = await wppAction('save_contact', { phone: '+52 1 55 0000 0000', firstName: 'Juan', lastName: 'Vega', syncToPhone: false });
  assert.deepEqual(saves, [{ id: '5215500000000@c.us', firstName: 'Juan', options: { lastName: 'Vega', syncAddressBook: false } }]);
  assert.deepEqual(result.saved, { id: '5215500000000@c.us', name: 'Juan Vega', isMyContact: true });
  await assert.rejects(() => wppAction('save_contact', { contactId: '200@g.us', firstName: 'Group' }), /group/);
  await assert.rejects(() => wppAction('save_contact', { phone: '4915100000000', firstName: 'Nobody' }), /not on WhatsApp/);
});

test('save_contact reports a missing WhatsApp capability instead of inventing a fallback', async () => {
  const save = globalThis.WPP.contact.save; delete globalThis.WPP.contact.save;
  try {
    const plan = await wppAction('save_contact', { contactId: '1@lid', firstName: 'Juan', dryRun: true });
    assert.equal(plan.capability, false); assert.match(plan.note, /capability unavailable/);
    await assert.rejects(() => wppAction('save_contact', { contactId: '1@lid', firstName: 'Juan' }), /capability unavailable: contact.save/);
  } finally { globalThis.WPP.contact.save = save; }
});
