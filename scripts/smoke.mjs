import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import electron from 'electron';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'duet-smoke-'));
const env = { ...process.env, DUET_SMOKE_DATA: directory };
delete env.ELECTRON_RUN_AS_NODE;
try {
  const child = spawn(electron, [path.resolve(import.meta.dirname, '..'), '--smoke-test'], { env, stdio: 'inherit', windowsHide: true });
  const timeout = setTimeout(() => child.kill(), 90000);
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); }).finally(() => clearTimeout(timeout));
  if (code !== 0) throw new Error(`Electron fixture exited with ${code}.`);
  const result = JSON.parse(fs.readFileSync(path.join(directory, 'smoke-result.json'), 'utf8'));
  if (!result.passed) throw new Error(result.error || 'Fixture did not pass.');
  console.log(JSON.stringify(result, null, 2));
} finally {
  // Only the unique, script-created fixture directory is eligible for cleanup.
  if (path.dirname(directory) !== os.tmpdir() || !path.basename(directory).startsWith('duet-smoke-')) throw new Error('Unsafe fixture cleanup path.');
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
