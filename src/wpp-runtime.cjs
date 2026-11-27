const fs = require('node:fs');
const { isWhatsApp } = require('./policy.cjs');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// Runs inside WhatsApp's page world. Only named operations are accepted; no agent JavaScript.
async function wppAction(action, args = {}) {
  const W = globalThis.WPP;
  if (!W?.isReady) throw new Error('WhatsApp integration is not ready. Wait for linking/sync, then retry a READ operation.');
  // Compatibility shim (Nov 2026): WhatsApp Web removed UserPrefs.getMeLidUserOrThrow, which WA-JS 4.8.x
  // still calls for group/LID sends. Rebuild it from getMaybeMeLidUser when the native one is missing.
  try {
    const prefs = W.whatsapp?.UserPrefs;
    if (prefs && typeof prefs.getMeLidUserOrThrow !== 'function' && typeof prefs.getMaybeMeLidUser === 'function') {
      prefs.getMeLidUserOrThrow = () => { const lid = prefs.getMaybeMeLidUser(); if (!lid) throw new Error('Own LID is not available yet.'); return lid; };
    }
  } catch { /* leave WA-JS behaviour unchanged if the store cannot be patched */ }
  const selfLid = () => { try { return W.conn.getMyUserLid?.(); } catch { return null; } };
  const id = value => typeof value === 'string' ? value : value?._serialized || (value?.user && value?.server ? `${value.user}@${value.server}` : value?.id ? id(value.id) : null);
  const text = value => typeof value === 'string' ? value : '';
  // For media, WA-JS puts a base64 JPEG thumbnail in `body` and the user's words in `caption`.
  // Return the caption so agents (and search) see what was written under a photo or file.
  const MEDIA_TYPES = ['image','video','audio','ptt','document','sticker'];
  const isMediaMsg = m => Boolean(m.isMedia || m.mediaKey || MEDIA_TYPES.includes(m.type));
  const looksLikeThumbnail = s => s.length > 200 && /^[A-Za-z0-9+/=\s]+$/.test(s.slice(0, 400));
  const messageText = m => {
    if (!isMediaMsg(m)) return text(m.body || m.caption);
    const caption = text(m.caption);
    if (caption) return caption;
    const body = text(m.body);
    return body && !looksLikeThumbnail(body) ? body : '';
  };
  const message = raw => {
    const m = raw?.toJSON ? raw.toJSON() : raw;
    const fromMe = Boolean(m.fromMe ?? m.id?.fromMe ?? id(m.id)?.startsWith('true_'));
    return { id: id(m.id), chatId: id(m.chatId || m.id?.remote) || id(m.id)?.match(/^(?:true|false)_(.+?@[^_]+)_/)?.[1] || id(fromMe ? m.to : m.from), from: id(m.from), to: id(m.to), senderId: id(m.author || m.from), fromMe, type: m.type, text: messageText(m), timestamp: m.t || m.timestamp, ack: m.ack, hasMedia: isMediaMsg(m), filename: m.filename || null, mimetype: m.mimetype || null, size: m.size || null, quotedMessageId: id(m.quotedMsgKey) || m.quotedStanzaID || null };
  };
  const contact = raw => {
    const c = raw?.toJSON ? raw.toJSON() : raw;
    return { id: id(c.id), name: c.name || c.formattedName || c.pushname || c.shortName || id(c.id), phone: c.id?.user || id(c.id)?.split('@')[0] || null, isMyContact: Boolean(c.isMyContact), isBusiness: Boolean(c.isBusiness) };
  };
  const chat = raw => {
    const c = raw;
    return { id: id(c.id), title: c.name || c.formattedTitle || c.contact?.name || c.contact?.pushname || id(c.id), isGroup: Boolean(c.isGroup || id(c.id)?.endsWith('@g.us')), unreadCount: c.unreadCount || 0, archived: Boolean(c.archive), pinned: Boolean(c.pin), timestamp: c.t, lastMessage: c.lastReceivedKey ? id(c.lastReceivedKey) : null };
  };
  const fn = name => {
    let result = W;
    for (const part of name.split('.')) result = result?.[part];
    if (typeof result !== 'function') throw new Error(`WhatsApp capability unavailable: ${name}. Report this version mismatch; do not invent a fallback send.`);
    return result;
  };
  const invoke = (name, ...values) => fn(name)(...values);
  const sendResult = async promise => { const r = await promise; const messageId = id(r.id); return { messageId, chatId: messageId?.match(/^(?:true|false)_(.+?@[^_]+)_/)?.[1] || id(r.to), ack: r.ack ?? null, status: r.ack >= 1 ? 'server_acknowledged' : 'submitted', note: 'Server acknowledgement is not recipient delivery. Use message_status for delivery/read receipts.' }; };
  const jid = value => {
    if (typeof value !== 'string' || !/^[\w.:-]+@(c\.us|s\.whatsapp\.net|g\.us|lid)$/.test(value)) throw new Error('Use a stable chat ID returned by resolve_contact, list_chats or search_chats.');
    return value;
  };
  if (!globalThis.__duetEvents) {
    const state = { boot: `${Date.now()}-${Math.random().toString(36).slice(2)}`, enabled: false, sequence: 0, items: [] };
    const push = (type, payload) => { if (state.enabled) { state.items.push({ sequence: ++state.sequence, type, payload }); state.items = state.items.slice(-5000); } };
    W.on('chat.new_message', m => push('message', message(m)));
    W.on('chat.msg_ack_change', e => push('message.ack', { id: id(e.id || e.msg?.id), ack: e.ack }));
    W.on('chat.msg_edited', e => push('message.edited', message(e.msg)));
    W.on('chat.msg_revoke', e => push('message.deleted', { id: id(e.id), chatId: id(e.from) }));
    globalThis.__duetEvents = state;
  }
  const events = globalThis.__duetEvents;
  if (action === 'capture_events') { events.enabled = Boolean(args.enabled); if (!events.enabled) events.items = []; return { enabled: events.enabled }; }
  if (action === 'events') return { boot: events.boot, events: events.items.filter(e => e.sequence > (args.after || 0)), oldestSequence: events.items[0]?.sequence || events.sequence + 1 };
  if (action === 'own_profile_photo') {
    const ownIds = new Set([id(W.conn.getMyUserId()), id(selfLid())]);
    let lastError;
    for (const ownId of ownIds) {
      if (!ownId) continue;
      try {
        const url = await W.contact.getProfilePictureUrl(ownId);
        if (url) return url;
      } catch (error) { lastError = error; }
    }
    if (lastError) throw lastError;
    return null;
  }
  if (action === 'status') {
    const names = ['chat.list','chat.getMessages','chat.sendTextMessage','chat.sendFileMessage','chat.downloadMedia','chat.editMessage','chat.deleteMessage','chat.sendReactionToMessage','chat.getMessageACK','contact.list','contact.save','group.getParticipants','group.create','whatsapp.msgFindSearch'];
    const capabilities = Object.fromEntries(names.map(name => { try { return [name, Boolean(fn(name))]; } catch { return [name, false]; } }));
    const mainReady = W.conn.isMainReady?.() ?? true;
    return { ready: mainReady, authenticated: W.conn.isAuthenticated(), mainReady, mainLoaded: W.conn.isMainLoaded?.() ?? null, historySync: W.conn.getHistorySyncProgress?.() ?? null, visibility: document.visibilityState, selfId: id(selfLid() || W.conn.getMyUserId()), integrationVersion: W.version, searchEngine: capabilities['whatsapp.msgFindSearch'] ? 'indexed' : 'history-scan', capabilities };
  }
  if (W.conn.isMainReady && !W.conn.isMainReady()) throw new Error('WhatsApp is still downloading/synchronizing this account. Check account_status; do not interpret an empty chat index as a complete result.');
  if (action === 'list_chats' || action === 'search_chats') {
    const all = (await invoke('chat.list', { onlyGroups: args.groupsOnly || undefined, onlyWithUnreadMessage: args.unreadOnly || undefined })).map(chat);
    const query = text(args.query).toLocaleLowerCase();
    const filtered = query ? all.filter(c => `${c.title} ${c.id}`.toLocaleLowerCase().includes(query)) : all;
    const offset = args.offset || 0, limit = Math.min(args.limit || 50, 500);
    return { chats: filtered.slice(offset, offset + limit), total: filtered.length, nextOffset: offset + limit < filtered.length ? offset + limit : null, note: 'WhatsApp-synced chat index; not limited to visible rows.' };
  }
  if (action === 'resolve_contact') {
    const number = text(args.phone).replace(/[^\d]/g, '');
    if (number.length < 5 || number.length > 20) throw new Error('Provide a complete phone number including country code.');
    const result = await invoke('contact.queryWidExists', `${number}@c.us`);
    return { exists: Boolean(result), chatId: id(result?.lid || result?.wid || result?.id), phone: number };
  }
  if (action === 'list_contacts') {
    const all = (await invoke('contact.list')).map(contact), query = text(args.query).toLocaleLowerCase();
    const matches = query ? all.filter(c => `${c.name} ${c.id}`.toLocaleLowerCase().includes(query)) : all;
    const offset = args.offset || 0, limit = Math.min(args.limit || 50, 500);
    return { contacts: matches.slice(offset, offset + limit), total: matches.length, nextOffset: offset + limit < matches.length ? offset + limit : null };
  }
  if (action === 'get_messages') {
    const list = await invoke('chat.getMessages', jid(args.chatId), { count: Math.min(args.limit || 50, 500), ...(args.before ? { id: args.before, direction: 'before' } : args.after ? { id: args.after, direction: 'after' } : {}), onlyUnread: args.unreadOnly || false });
    const messages = list.map(message);
    return { chatId: args.chatId, messages, oldestMessageId: messages[0]?.id || null, newestMessageId: messages.at(-1)?.id || null, mayHaveMore: messages.length >= (args.limit || 50), note: 'Paginate by message IDs. Only history available to this linked WhatsApp client can be retrieved.' };
  }
  if (action === 'search_messages') {
    let indexed = false; try { indexed = Boolean(fn('whatsapp.msgFindSearch')); } catch {}
    if (indexed && !args.cursor) {
      const result = await invoke('whatsapp.msgFindSearch', { searchTerm: args.query, count: Math.min(args.limit || 50, 200), page: args.page || 0, ...(args.chatId ? { remote: new W.whatsapp.Wid(jid(args.chatId), { intentionallyUsePrivateConstructor: true }) } : {}) });
      return { engine: 'indexed', messages: result.messages.map(message), eof: result.eof, canceled: result.canceled, nextPage: result.eof ? null : (args.page || 0) + 1 };
    }
    if (args.page && !args.cursor) throw new Error('Indexed search is unavailable in this WhatsApp version. Start without page and follow nextCursor from the history-scan result.');
    const owner = id(selfLid() || W.conn.getMyUserId());
    const state = args.cursor ? JSON.parse(args.cursor) : { owner, query: args.query, chatId: args.chatId || null, index: 0, before: null };
    if (state.owner !== owner || !Number.isInteger(state.index) || state.index < 0 || (state.before !== null && typeof state.before !== 'string')) throw new Error('Invalid search cursor or cursor belongs to a different account.');
    if (state.query !== args.query || state.chatId !== (args.chatId || null)) throw new Error('Search cursor belongs to a different query or account chat.');
    const chats = args.chatId ? [{ id: jid(args.chatId) }] : (await invoke('chat.list', {})).map(chat).sort((a,b) => a.id.localeCompare(b.id));
    const matches = [], coverage = { chatsVisited: 0, messagesScanned: 0, historyPages: 0 }, warnings = [];
    const query = args.query.toLocaleLowerCase();
    while (state.index < chats.length && coverage.historyPages < 3 && matches.length < (args.limit || 50)) {
      const selected = chats[state.index].id;
      const raw = await invoke('chat.getMessages', selected, { count: 100, ...(state.before ? { id: state.before, direction: 'before' } : {}) });
      coverage.historyPages++; coverage.chatsVisited++;
      const batch = raw.map(message).filter(m => m.id !== state.before).sort((a,b) => (b.timestamp || 0) - (a.timestamp || 0));
      let stopped = false;
      for (const m of batch) {
        coverage.messagesScanned++; state.before = m.id;
        if (m.text.toLocaleLowerCase().includes(query)) matches.push(m);
        if (matches.length >= (args.limit || 50)) { stopped = true; break; }
      }
      if (!stopped && (raw.length < 100 || !batch.length)) { if (raw.length && !batch.length) warnings.push('History pagination did not advance; that chat may have a sync gap.'); state.index++; state.before = null; }
    }
    const eof = state.index >= chats.length;
    return { engine: 'history-scan', messages: matches, eof, nextCursor: eof ? null : JSON.stringify(state), coverage, warnings, note: 'Bounded scan of WhatsApp-available history. Continue nextCursor for additional coverage; no matches on this page is not a global no-match until eof.' };
  }
  if (action === 'open_chat') { await invoke('chat.openChatBottom', jid(args.chatId)); return chat(await invoke('chat.get', args.chatId)); }
  if (action === 'chat_info') return chat(await invoke('chat.get', jid(args.chatId)));
  // Last message and activity time for many chats in one call (used by changed_chats; read-only).
  if (action === 'chat_activity') {
    const chats = [];
    for (const requestedId of (args.chatIds || []).slice(0, 500)) {
      try { const c = await invoke('chat.get', jid(requestedId)); chats.push(c ? { requestedId, ...chat(c) } : { requestedId, missing: true }); }
      catch (error) { chats.push({ requestedId, error: error.message }); }
    }
    return { chats };
  }
  // Create or rename a contact through WhatsApp Web's own save-contact action (WPP.contact.save), the same one
  // behind WhatsApp Web's "New contact" form. syncToPhone is that form's "Sync contact to phone" option.
  if (action === 'save_contact') {
    let target = args.contactId ? jid(args.contactId) : null;
    if (!target) {
      const number = text(args.phone).replace(/[^\d]/g, '');
      if (number.length < 5 || number.length > 20) throw new Error('Provide a complete phone number including country code.');
      const exists = await invoke('contact.queryWidExists', `${number}@c.us`);
      if (!exists) throw new Error('This phone number is not on WhatsApp.');
      target = id(exists.wid) || id(exists.lid);
    }
    if (target.endsWith('@g.us')) throw new Error('A group cannot be saved as a contact.');
    let entry = null; try { entry = await invoke('contact.getPnLidEntry', target); } catch { /* older WhatsApp builds */ }
    const phoneId = id(entry?.phoneNumber) || (target.endsWith('@c.us') ? target : null), lid = id(entry?.lid) || (target.endsWith('@lid') ? target : null);
    let existing = null; try { existing = await invoke('contact.get', phoneId || target); } catch {}
    const ex = existing?.toJSON ? existing.toJSON() : existing;
    let capability = false; try { capability = Boolean(fn('contact.save')); } catch {}
    const plan = {
      contactId: target, phoneId, lid, phone: phoneId ? phoneId.split('@')[0] : null,
      current: ex ? { name: ex.name || null, shortName: ex.shortName || null, pushname: ex.pushname || null, isMyContact: Boolean(ex.isMyContact), syncToAddressbook: entry?.contact?.syncToAddressbook ?? null } : null,
      wouldSave: { firstName: args.firstName, lastName: args.lastName || '', syncToPhone: Boolean(args.syncToPhone) },
      capability, ready: capability && Boolean(phoneId || lid)
    };
    if (args.dryRun) return { ...plan, note: capability ? 'Dry run: nothing was saved.' : 'WhatsApp capability unavailable: contact.save. Saving would fail on this WhatsApp version.' };
    if (!capability) fn('contact.save'); // throws the standard capability error
    if (!plan.ready) throw new Error('WhatsApp knows neither a phone number nor a LID for this contact, so it cannot be saved.');
    const saved = await invoke('contact.save', phoneId || target, args.firstName, { lastName: args.lastName || '', syncAddressBook: Boolean(args.syncToPhone) });
    const s = saved?.toJSON ? saved.toJSON() : saved;
    return { ...plan, saved: s ? { id: id(s.id), name: s.name || null, isMyContact: Boolean(s.isMyContact) } : null, note: 'Saved with WhatsApp Web\'s own contact action. With syncToPhone, WhatsApp also adds it to the phone\'s address book; confirm on the phone.' };
  }
  if (action === 'message_status') { const r = await invoke('chat.getMessageACK', args.messageId); return { ...r, participants: r.participants.map(p => ({ id: id(p.wid || p.id), deliveredAt: p.deliveredAt, readAt: p.readAt, playedAt: p.playedAt })) }; }
  if (action === 'send_text') return sendResult(invoke('chat.sendTextMessage', jid(args.chatId), args.text, { waitForAck: true, markIsRead: false, detectMentioned: false, ...(args.replyTo ? { quotedMsg: args.replyTo } : {}) }));
  if (action === 'send_file') return sendResult(invoke('chat.sendFileMessage', jid(args.chatId), args.data, { type: args.type || 'document', filename: args.filename, mimetype: args.mimetype, caption: args.caption || '', isPtt: args.voiceNote || false, waitForAck: true, markIsRead: false }));
  if (action === 'download_media') {
    const blob = await invoke('chat.downloadMedia', args.messageId);
    if (blob.size > 100 * 1024 * 1024) throw new Error('Media exceeds the 100 MiB transfer limit.');
    const dataUrl = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(blob); });
    return { dataUrl, size: blob.size, mimetype: blob.type };
  }
  if (action === 'react_message') return invoke('chat.sendReactionToMessage', args.messageId, args.emoji || false);
  if (action === 'edit_message') return sendResult(invoke('chat.editMessage', args.messageId, args.text, { waitForAck: true }));
  if (action === 'delete_message') return invoke('chat.deleteMessage', jid(args.chatId), args.messageIds, false, Boolean(args.forEveryone));
  if (action === 'forward_message') { const failed = await invoke('chat.forwardMessages', jid(args.chatId), args.messageIds); return { failedMessageIds: failed.map(x => id(x.id || x)), allForwarded: failed.length === 0 }; }
  if (action === 'chat_action') {
    const names = { mark_read: 'chat.markIsRead', mark_unread: 'chat.markIsUnread', archive: 'chat.archive', unarchive: 'chat.unarchive', pin: 'chat.pin', unpin: 'chat.unpin', mute: 'chat.mute', unmute: 'chat.unmute', delete: 'chat.delete' };
    if (!names[args.action]) throw new Error('Unsupported chat action.');
    const r = await invoke(names[args.action], jid(args.chatId), ...(args.action === 'mute' ? [{ duration: args.durationSeconds || 28800 }] : []));
    return r === undefined ? { completed: true } : JSON.parse(JSON.stringify(r));
  }
  if (action === 'group_info') {
    const chatId = jid(args.chatId), participants = await invoke('group.getParticipants', chatId);
    return { chat: chat(await invoke('chat.get', chatId)), participants: participants.map(p => ({ id: id(p.id), isAdmin: Boolean(p.isAdmin), isSuperAdmin: Boolean(p.isSuperAdmin) })) };
  }
  if (action === 'group_action') {
    const participants = (args.participants || []).map(jid);
    if (args.action === 'create') { const result = await invoke('group.create', args.subject, participants, undefined); return { chatId: id(result.gid) }; }
    const chatId = jid(args.chatId);
    const names = { add: 'group.addParticipants', remove: 'group.removeParticipants', promote: 'group.promoteParticipants', demote: 'group.demoteParticipants', leave: 'group.leave', subject: 'group.setSubject', description: 'group.setDescription', invite: 'group.getInviteCode' };
    if (!names[args.action]) throw new Error('Unsupported group action.');
    const result = await invoke(names[args.action], chatId, ['add','remove','promote','demote'].includes(args.action) ? participants : args.action === 'subject' ? args.subject : args.description);
    return result === undefined ? { completed: true } : JSON.parse(JSON.stringify(result));
  }
  throw new Error('Unknown WhatsApp operation.');
}

class WhatsAppRuntime {
  constructor() { this.pending = new Map(); this.bundle = fs.readFileSync(require.resolve('@wppconnect/wa-js'), 'utf8'); }
  async ensure(contents, timeout = 20000) {
    if (!isWhatsApp(contents.getURL())) throw new Error('WhatsApp page is not loaded.');
    if (this.pending.has(contents.id)) return this.pending.get(contents.id);
    const promise = (async () => {
      const present = await contents.executeJavaScript('Boolean(globalThis.WPP)');
      if (!present) await contents.executeJavaScript(this.bundle + '\n;void 0;');
      const start = Date.now();
      while (Date.now() - start < timeout) {
        if (contents.isDestroyed()) throw new Error('WhatsApp view closed.');
        if (await contents.executeJavaScript('Boolean(globalThis.WPP?.isReady && globalThis.WPP?.conn?.isAuthenticated())')) return;
        await wait(250);
      }
      throw new Error('WhatsApp integration is still initializing, unlinked, or incompatible. Check account_status and the app; do not retry writes automatically.');
    })();
    this.pending.set(contents.id, promise);
    try { await promise; } finally { this.pending.delete(contents.id); }
  }
  async call(contents, action, args = {}) {
    await this.ensure(contents);
    const code = `(${wppAction.toString()})(${JSON.stringify(action)},${JSON.stringify(args)})`;
    return contents.executeJavaScript(code);
  }
}
module.exports = { WhatsAppRuntime, wppAction };
