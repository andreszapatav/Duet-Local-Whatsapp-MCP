const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isWhatsApp, browserLink, profilePhotoLink, secretEqual } = require('../src/policy.cjs');

test('only ordinary web links can be handed to the system browser', () => {
  assert.equal(browserLink('https://example.test/link#section'), 'https://example.test/link#section');
  assert.equal(browserLink('http://example.test/'), 'http://example.test/');
  for (const url of ['about:blank', 'file:///example', 'javascript:void(0)', 'codex://example', 'https://user:password@example.test/', 'broken']) {
    assert.equal(browserLink(url), null);
  }
});

test('profile images must come directly from an HTTPS WhatsApp CDN', () => {
  const valid = 'https://pps.whatsapp.net/example.jpg';
  assert.equal(profilePhotoLink(valid), valid);
  for (const url of ['http://pps.whatsapp.net/example.jpg', 'https://pps.whatsapp.net.example.test/example.jpg', 'https://whatsapp.net:8080/example.jpg']) {
    assert.equal(profilePhotoLink(url), null);
  }
});
test('navigation only accepts official HTTPS WhatsApp Web origin', () => {
  assert.equal(isWhatsApp('https://web.whatsapp.com/'), true);
  for (const url of ['http://web.whatsapp.com', 'https://web.whatsapp.com.attacker.test', 'https://attacker.test/web.whatsapp.com', 'javascript:alert(1)', 'file:///test']) assert.equal(isWhatsApp(url), false);
});
test('bridge secrets compare exactly', () => {
  assert.equal(secretEqual('abc', 'abc'), true);
  assert.equal(secretEqual('abc', 'abd'), false);
  assert.equal(secretEqual('abc', 'ab'), false);
});
