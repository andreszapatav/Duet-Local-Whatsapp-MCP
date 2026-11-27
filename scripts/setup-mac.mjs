import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { profileDirectory } from '../src/platform.cjs';

if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error('This setup is for an Apple Silicon Mac using native arm64 Node.js (22.12 or newer). Run it on the Mac, outside Rosetta.');
}
if (Number(os.release().split('.')[0]) < 22) throw new Error('macOS Ventura 13 or newer is required.');
const source = path.resolve(import.meta.dirname, '../release/WhatsApp-Duet-darwin-arm64/WhatsApp-Duet.app');
if (!fs.existsSync(source)) throw new Error('Run npm run package:mac and npm run verify:packaged first.');
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', source], { stdio: 'inherit' });
const applications = path.join(os.homedir(), 'Applications');
const destination = path.join(applications, 'WhatsApp-Duet.app');
const configFile = path.resolve(import.meta.dirname, '../mac-mcp-config.json');
if (fs.existsSync(destination)) throw new Error(`Already installed at ${destination}. Quit Duet and review the existing installation before replacing it. Its profile stays separate.`);
if (fs.existsSync(configFile)) throw new Error(`MCP path configuration already exists at ${configFile}. Review it before installing again.`);
fs.mkdirSync(applications, { recursive: true });
fs.cpSync(source, destination, { recursive: true, dereference: false, verbatimSymlinks: true, force: false, errorOnExist: true });
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', destination], { stdio: 'inherit' });
const executable = path.join(destination, 'Contents/MacOS/WhatsApp-Duet');
const discovery = path.join(profileDirectory({ platform: 'darwin', appData: path.join(os.homedir(), 'Library/Application Support') }), 'agent-connection.json');
const config = {
  mcpServers: { 'whatsapp-duet': {
    command: executable, args: [path.join(destination, 'Contents/Resources/app.asar/src/mcp.mjs')],
    env: { ELECTRON_RUN_AS_NODE: '1', DUET_APP: executable, DUET_DISCOVERY: discovery }
  } }
};
// This describes paths only; it does not include a bridge secret or change Codex settings.
fs.writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n', { flag: 'wx' });
console.log(`Installed at ${destination}\nMCP configuration saved to mac-mcp-config.json. Register it with Codex, then open Duet and link your own WhatsApp account. Access starts disabled.`);
