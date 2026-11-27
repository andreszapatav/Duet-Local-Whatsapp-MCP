import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { listPackage } from '@electron/asar';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const mac = process.platform === 'darwin';
const folder = path.resolve(process.env.DUET_PACKAGE_DIR || `release/WhatsApp-Duet-${process.platform}-${process.arch}`);
const bundle = path.join(folder, 'WhatsApp-Duet.app');
const resources = mac ? path.join(bundle, 'Contents/Resources') : path.join(folder, 'resources');
const executable = mac ? path.join(bundle, 'Contents/MacOS/WhatsApp-Duet') : path.join(folder, 'WhatsApp-Duet.exe');
const files = listPackage(path.join(resources, 'app.asar'));
if (mac) {
  const header = fs.readFileSync(executable).subarray(0, 8);
  assert.equal(header.readUInt32LE(0), 0xfeedfacf, 'Expected a native 64-bit Mach-O executable');
  assert.equal(header.readUInt32LE(4), process.arch === 'arm64' ? 0x0100000c : 0x01000007, 'Executable must match the host architecture');
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' });
  const plist = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(bundle, 'Contents/Info.plist')], { encoding: 'utf8' }));
  assert(plist.NSCameraUsageDescription && plist.NSMicrophoneUsageDescription, 'Camera and microphone usage descriptions required');
  assert.equal(plist.CFBundleIdentifier, 'local.whatsapp.duet');
}
assert(!files.some(p => /^[/\\]\.duet-data([/\\]|$)/.test(p)), 'Private session files must not be packaged');
assert(!files.some(p => /^[/\\]node_modules[/\\]electron([/\\]|$)/.test(p)), 'Development Electron package must not be shipped');
const client = new Client({ name: 'packaged-duet-test', version: '1.0' });
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'duet-mcp-'));
fs.writeFileSync(path.join(temporary, 'settings.json'), JSON.stringify({agentEnabled:[false,false]}));
try {
  await client.connect(new StdioClientTransport({ command: executable, args: [path.join(resources, 'app.asar/src/mcp.mjs')], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DUET_DISCOVERY: path.join(temporary, 'agent-connection.json') } }));
  const tools = await client.listTools();
  assert.equal(tools.tools.length, 32);
  assert.match(client.getInstructions(), /FULL ACCESS kill switch/);
  const result = await client.callTool({ name: 'list_accounts', arguments: {} });
  assert.equal(result.isError, undefined, 'Disabled-account metadata remains readable without starting Duet');
  console.log('Packaged MCP handshake passed; 32 tools; global instructions; private session data excluded; disabled metadata readable.');
} finally { await client.close(); fs.rmSync(temporary, { recursive: true, force: true }); }
