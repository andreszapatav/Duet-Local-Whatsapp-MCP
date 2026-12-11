import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import accountsModule from './accounts.cjs';

let launchPromise;
export function settings(discovery) {
  try { return JSON.parse(fs.readFileSync(path.join(path.dirname(discovery), 'settings.json'), 'utf8')); }
  catch { return {}; }
}
export function offlineAccounts(discovery) {
  const { accounts } = accountsModule.readAccounts(path.dirname(discovery));
  return accounts.map(({ id, label, agentEnabled }) => ({ id, label, agentEnabled, status: 'Not connected', access: 'full' }));
}
async function connection(discovery, executable) {
  if (fs.existsSync(discovery)) {
    const saved = JSON.parse(fs.readFileSync(discovery, 'utf8'));
    if (!Number.isInteger(saved.port) || saved.port < 1 || saved.port > 65535 || !/^[a-f0-9]{64}$/.test(saved.token)) throw new Error('Invalid Duet connection descriptor.');
    let alive = true;
    if (Number.isInteger(saved.pid)) { try { process.kill(saved.pid, 0); } catch (error) { if (error.code === 'ESRCH') alive = false; } }
    if (alive) return saved;
    fs.unlinkSync(discovery); // Only stale, ephemeral discovery data; never account/session files.
  }
  if (!offlineAccounts(discovery).some(a => a.agentEnabled)) throw new Error('Duet agents are disabled by the persistent kill switches. Only the user may turn them on in the sidebar. Do not change settings to bypass this.');
  if (!executable || !fs.existsSync(executable)) throw new Error('Duet is not running. Its installed executable path is missing; repair the global Duet location manifest.');
  if (!launchPromise) launchPromise = (async () => {
    const environment = { ...process.env }; delete environment.ELECTRON_RUN_AS_NODE;
    const child = spawn(executable, ['--background'], { cwd: path.dirname(executable), env: environment, windowsHide: true, detached: true, stdio: 'ignore' });
    child.on('error', () => {}); child.unref();
    for (let i = 0; i < 100; i++) { if (fs.existsSync(discovery)) return; await new Promise(resolve => setTimeout(resolve, 250)); }
    throw new Error('Duet did not start its agent bridge. Open the app to check linking or startup errors.');
  })().finally(() => { launchPromise = null; });
  await launchPromise;
  return connection(discovery, executable);
}
export async function callDuet(discovery, executable, tool, args = {}) {
  if (tool === 'list_accounts' && !fs.existsSync(discovery) && !offlineAccounts(discovery).some(a => a.agentEnabled)) return offlineAccounts(discovery);
  const { port, token } = await connection(discovery, executable);
  const response = await fetch(`http://127.0.0.1:${port}/tool`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ tool, args }), signal: AbortSignal.timeout(110000) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Duet request failed');
  return data.result;
}
