const test = require('node:test');
const assert = require('node:assert/strict');
const { wppAction } = require('../src/wpp-runtime.cjs');

// WA-JS returns a base64 JPEG thumbnail in `body` for media; the words written under it are in `caption`.
const thumb = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAQFBQkGCQkJCQkKCAkICgsLCgoLCwwKCwoLCgwMDAwNDQwMDAwMDw4PDAwNDw8PDw0OERERDhEQEBETERMREQ0BBAQECAYIBwgIBwgGCAYICAgHBwgICQcHBwcHCQoJCAgICAkKCQgIBggICQkJCgoJCQoICQgKCgoKCg4QDg4O';
const records = [
  { id: 'true_1@lid_a', from: '9@lid', to: '1@lid', fromMe: true, type: 'chat', body: 'Hola', t: 1 },
  { id: 'true_1@lid_b', from: '9@lid', to: '1@lid', fromMe: true, type: 'image', body: thumb, caption: 'La ventana mide unos 220cm de largo.', t: 2 },
  { id: 'true_1@lid_c', from: '9@lid', to: '1@lid', fromMe: true, type: 'image', body: thumb, t: 3 },
  { id: 'true_1@lid_d', from: '9@lid', to: '1@lid', fromMe: true, type: 'document', body: thumb, caption: '', filename: 'plano.pdf', t: 4 }
];

test.before(() => {
  globalThis.WPP = {
    isReady: true, on: () => {}, conn: { isMainReady: () => true },
    chat: { getMessages: async () => records, list: async () => [{ id: { _serialized: '1@lid' } }] },
    whatsapp: { Wid: class { constructor(v) { this._serialized = v; } }, msgFindSearch: async () => ({ messages: [], eof: true }) }
  };
});
test.after(() => { delete globalThis.WPP; });

test('media messages expose their caption as text, never the thumbnail', async () => {
  const { messages } = await wppAction('get_messages', { chatId: '1@lid', limit: 10 });
  assert.equal(messages[0].text, 'Hola');
  assert.equal(messages[1].text, 'La ventana mide unos 220cm de largo.');
  assert.equal(messages[1].hasMedia, true);
  assert.equal(messages[2].text, '');
  assert.equal(messages[3].text, '');
  for (const m of messages) assert.ok(!m.text.startsWith('/9j/'));
});
