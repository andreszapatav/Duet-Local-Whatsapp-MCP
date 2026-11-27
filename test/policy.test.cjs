const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isWhatsApp, secretEqual } = require('../src/policy.cjs');
test('navigation only accepts official HTTPS WhatsApp Web origin', () => {
  assert.equal(isWhatsApp('https://web.whatsapp.com/'), true);
  for (const url of ['http://web.whatsapp.com', 'https://web.whatsapp.com.attacker.test', 'https://attacker.test/web.whatsapp.com', 'javascript:alert(1)', 'file:///test']) assert.equal(isWhatsApp(url), false);
});
test('bridge secrets compare exactly', () => {
  assert.equal(secretEqual('abc', 'abc'), true);
  assert.equal(secretEqual('abc', 'abd'), false);
  assert.equal(secretEqual('abc', 'ab'), false);
});
