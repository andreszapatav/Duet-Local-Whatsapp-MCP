const crypto = require('node:crypto');

function isWhatsApp(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && u.hostname === 'web.whatsapp.com'; }
  catch { return false; }
}
function secretEqual(a, b) {
  const x = Buffer.from(a || ''), y = Buffer.from(b || '');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
module.exports = { isWhatsApp, secretEqual };
