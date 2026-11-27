const crypto = require('node:crypto');

function isWhatsApp(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && u.hostname === 'web.whatsapp.com'; }
  catch { return false; }
}
function browserLink(url) {
  try {
    const target = new URL(url);
    if (['https:', 'http:'].includes(target.protocol) && !target.username && !target.password) return target.href;
  } catch {}
  return null;
}
function profilePhotoLink(url) {
  if (!url) return null;
  const link = browserLink(url);
  if (!link) return null;
  const target = new URL(link);
  return target.protocol === 'https:' && !target.port && target.hostname.endsWith('.whatsapp.net') ? link : null;
}
function secretEqual(a, b) {
  const x = Buffer.from(a || ''), y = Buffer.from(b || '');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
module.exports = { isWhatsApp, browserLink, profilePhotoLink, secretEqual };
