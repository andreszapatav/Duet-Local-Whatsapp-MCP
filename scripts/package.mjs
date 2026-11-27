import { packager } from '@electron/packager';
import { parseArgs } from 'node:util';
import { packageOptions } from './package-options.mjs';
const { values } = parseArgs({ options: { platform: { type: 'string' }, arch: { type: 'string' }, out: { type: 'string' } } });
const options = packageOptions(values);
if (options.platform === 'darwin' && process.platform !== 'darwin') {
  throw new Error('Build the macOS app on a Mac so its Apple Silicon code signature can be created and checked. Share the clean source archive instead of a Windows-generated .app.');
}
const paths = await packager(options);
if (paths.length !== 1) throw new Error('Packaging did not produce exactly one app.');
console.log(paths.join('\n'));
