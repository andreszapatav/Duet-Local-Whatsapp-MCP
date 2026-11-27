const path = require('node:path');

function profileDirectory({ platform = process.platform, packaged, executable, sourceRoot, appData }) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  // A macOS executable is inside a signed .app bundle. Never write profiles there.
  if (platform === 'darwin') return paths.join(appData, 'WhatsApp Duet');
  const root = packaged ? paths.dirname(paths.dirname(executable)) : sourceRoot;
  return paths.join(root, '.duet-data');
}

function browserUserAgent(chrome, platform = process.platform) {
  const identity = platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7'
    : platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64';
  // Chrome on Apple Silicon also uses the reduced Intel Mac identity.
  return `Mozilla/5.0 (${identity}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

module.exports = { profileDirectory, browserUserAgent };
