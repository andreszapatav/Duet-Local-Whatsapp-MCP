const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startBridge } = require('../src/bridge.cjs');
test('bridge rejects missing auth and browser origins, and removes discovery on shutdown', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duet-test-')), file = path.join(dir, 'connection.json');
  const bridge = await startBridge(file, async (tool, args) => ({ tool, args }));
  try {
    const { port, token } = JSON.parse(fs.readFileSync(file));
    const url = `http://127.0.0.1:${port}/tool`;
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tool: 'read_current_chat', args: { account: 'b' } }) };
    assert.equal((await fetch(url, init)).status, 403);
    const auth = { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } };
    assert.equal((await fetch(url, { ...auth, headers: { ...auth.headers, Origin: 'https://evil.test' } })).status, 403);
    const response = await fetch(url, auth);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).result.args.account, 'b');
  } finally { await bridge.close(); assert.equal(fs.existsSync(file), false); fs.rmSync(dir, { recursive: true }); }
});
test('MCP SDK client negotiates tools and forwards explicit account through the bridge', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duet-mcp-')), file = path.join(dir, 'connection.json');
  const bridge = await startBridge(file, async (tool, args) => tool === 'list_accounts' ? ['a', 'b', 'c', 'd'].map(id => ({ id })) : { account: args.account });
  const client = new Client({ name: 'duet-test', version: '1.0' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.resolve(__dirname, '../src/mcp.mjs')], env: { ...process.env, DUET_DISCOVERY: file } }));
    const listed = await client.listTools();
    assert.equal(listed.tools.length, 39);
    assert.match(client.getInstructions(), /FULL ACCESS kill switch/);
    assert.match(client.getInstructions(), /match the user's writing style in that specific chat/);
    assert.equal(listed.tools.some(t => /eval|javascript|authorize/.test(t.name)), false);
    const result = await client.callTool({ name: 'read_current_chat', arguments: { account: 'b' } });
    assert.equal(JSON.parse(result.content[0].text).account, 'b');
    const fourth = await client.callTool({ name: 'read_current_chat', arguments: { account: 'd' } });
    assert.equal(JSON.parse(fourth.content[0].text).account, 'd');
    const replacement = await client.callTool({ name: 'read_current_chat', arguments: { account: 'account-5' } });
    assert.equal(JSON.parse(replacement.content[0].text).account, 'account-5');
    const bad = await client.callTool({ name: 'read_current_chat', arguments: { account: 'e' } });
    assert.equal(bad.isError, true);
  } finally { await client.close(); await bridge.close(); fs.rmSync(dir, { recursive: true }); }
});
