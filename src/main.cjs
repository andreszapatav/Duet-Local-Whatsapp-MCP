const { Notification, app, BrowserWindow, WebContentsView, ipcMain, session, dialog, clipboard, shell, Menu, screen, systemPreferences } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { scriptFor } = require('./adapter.cjs');
const { isWhatsApp } = require('./policy.cjs');
const { WhatsAppRuntime, wppAction } = require('./wpp-runtime.cjs');
const { AgentService } = require('./agent-service.cjs');
const { parseTool } = require('./protocol.cjs');
const { startBridge } = require('./bridge.cjs');
const { profileDirectory, browserUserAgent } = require('./platform.cjs');
const { accountIds, accountSlot, readAccounts, visibleAccounts } = require('./accounts.cjs');
const smoke = process.argv.includes('--smoke-test');
const background = process.argv.includes('--background');
const runtime = new WhatsAppRuntime();
let service;
const profile = profileDirectory({ packaged: app.isPackaged, executable: app.getPath('exe'), sourceRoot: path.resolve(__dirname, '..'), appData: app.getPath('appData') });
// Tests get their own profile and single-instance lock, even while the real app is open.
const dataDir = smoke ? (process.env.DUET_SMOKE_DATA || path.join(profile, 'smoke')) : profile;
fs.mkdirSync(dataDir, { recursive: true });
app.setPath('userData', dataDir);
if (process.platform === 'win32') app.setAppUserModelId('local.whatsapp.duet');
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
const configPath = path.join(dataDir, 'settings.json');
const saved = readAccounts(dataDir);
const { accounts } = saved;
let { mode, selected, railCollapsed } = saved;
let win, bridge = null, bridgeEnabled = false, panel = false, queue = Promise.resolve(), bridgeQueue = Promise.resolve();
let accountPage = 'https://web.whatsapp.com/';
const discovery = path.join(dataDir, 'agent-connection.json');
const account = id => { const a = accounts.find(a => a.id === id); if (!a) throw new Error('Account is not configured in Duet.'); return a; };
const evaluate = (a, action, args) => a.view.webContents.executeJavaScriptInIsolatedWorld(999, [{ code: scriptFor(action, args) }]);
const serial = fn => { const result = queue.then(fn); queue = result.catch(() => {}); return result; };
function state() {
  return { accounts: accounts.map(({ id, label, status, agentEnabled, currentChat, integrationError }) => ({ id, label, status, agentEnabled, access: 'full', currentChat, integrationError })), accountLimit: accountIds.length, selected, mode, railCollapsed, panel, bridgeEnabled, drafts: service?.drafts || [], activity: service?.activity() || { watches: [], actions: [] }, dataDir, version: app.getVersion() };
}
function saveSettings() {
  const temporary = configPath + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify({ labels: accounts.map(a => a.label), mode, selected, railCollapsed, agentEnabled: accounts.map(a => a.agentEnabled) }, null, 2));
  fs.renameSync(temporary, configPath);
}
// A Windows notification for watch results; clicking it opens the activity drawer on that account.
function notifyUser({ title, body, account: accountId } = {}) {
  try {
    if (!Notification.isSupported()) return;
    const note = new Notification({ title: String(title || 'Duet').slice(0, 120), body: String(body || '').slice(0, 300), silent: false });
    note.on('click', () => {
      if (!win || win.isDestroyed()) return;
      if (accounts.some(a => a.id === accountId)) selected = accountId;
      panel = true; win.setSkipTaskbar(false); if (win.isMinimized()) win.restore(); win.show(); win.focus(); layout(); broadcast();
    });
    note.show();
  } catch {}
}
function broadcast() { if (win && !win.isDestroyed()) win.webContents.send('duet:state', state()); }
function audit(event, details) { fs.appendFileSync(path.join(dataDir, 'agent-audit.jsonl'), JSON.stringify({ at: new Date().toISOString(), event, ...details }) + '\n'); }
function layout() {
  if (!win || win.isDestroyed()) return;
  const [w, h] = win.getContentSize(), left = railCollapsed ? 64 : 216, right = panel ? 360 : 0, available = Math.max(100, w - left - right);
  const visible = visibleAccounts(accounts, selected, mode);
  const width = visible.length === 2 ? Math.floor((available - 1) / 2) : available;
  for (const a of accounts) {
    if (!a.view) continue;
    const index = visible.indexOf(a);
    a.view.setVisible(index >= 0);
    a.view.setBounds({ x: left + Math.max(index, 0) * (width + 1), y: 0, width, height: h });
  }
}
async function configureBridge(enabled) {
  bridgeEnabled = enabled;
  if (enabled && !bridge) bridge = await startBridge(discovery, (tool, args, gone) => ['wait_events', 'wait_watch'].includes(tool) ? dispatch(tool, args, gone) : serial(() => { if (gone?.()) throw new Error('The caller went away before this request ran; it was not run.'); return dispatch(tool, args); }));
  else if (!enabled && bridge) { const old = bridge; bridge = null;  await old.close(); }
  broadcast();
}
async function setAccountAgent(id, enabled) {
  const a = account(id);
  a.agentEnabled = enabled;
  saveSettings();
  if (!enabled) { service?.eventCursor.delete(a.id); a.view?.webContents.executeJavaScript("if(globalThis.__duetEvents){globalThis.__duetEvents.enabled=false;globalThis.__duetEvents.items=[];}").catch(() => {}); }
  broadcast();
  bridgeQueue = bridgeQueue.catch(() => {}).then(async () => {
    try { await configureBridge(accounts.some(a => a.agentEnabled)); }
    catch (error) { a.agentEnabled = false; bridgeEnabled = Boolean(bridge); broadcast(); throw error; }
  });
  return bridgeQueue;
}
function mcpConfig() {
  return { mcpServers: { 'whatsapp-duet': {
    command: process.execPath,
    args: [path.join(__dirname, 'mcp.mjs')],
    env: { DUET_DISCOVERY: discovery, ELECTRON_RUN_AS_NODE: '1', ...(app.isPackaged ? { DUET_APP: app.getPath('exe') } : {}) }
  } } };
}
function assertAgentAccess(a) {
  if (!bridgeEnabled) throw new Error('Agent access is disabled in the app.');
  if (a && !a.agentEnabled) throw new Error('Agent access is disabled for this account. Enable its MCP switch in the sidebar.');
}
async function dispatch(tool, args, gone) {
  args = parseTool(tool, args);
  if (tool === 'list_accounts') return state().accounts.map(({ currentChat, ...metadata }) => metadata);
  assertAgentAccess();
  const a = account(args.account);
  assertAgentAccess(a);
  if (tool === 'read_current_chat') return evaluate(a, 'snapshot', { maxChars: Math.min(50000, Math.max(1000, Number(args.maxChars) || 20000)) });
  if (tool === 'screenshot') return { mimeType: 'image/png', data: (await a.view.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64') };
  return service.dispatch(tool, args, gone);
}
async function localAction(name, args = {}) {
  if (name === 'select') { account(args.account); selected = args.account; saveSettings(); layout(); }
  else if (name === 'addAccount') await addAccount();
  else if (name === 'mode') { if (!['split', 'single'].includes(args.mode)) throw new Error('Invalid layout'); mode = accounts.length > 1 ? args.mode : 'single'; saveSettings(); layout(); }
  else if (name === 'panel') { panel = Boolean(args.open); layout(); }
  else if (name === 'sidebar') { railCollapsed = Boolean(args.collapsed); saveSettings(); layout(); }
  else if (name === 'agentAccess') await setAccountAgent(args.account, Boolean(args.enabled));
  else if (name === 'rename') {
    const a = account(args.account), label = String(args.label || '').trim().slice(0, 28); if (!label) throw new Error('Enter a name.');
    a.label = label; saveSettings();
  }
  else if (name === 'reload') { const a = account(args.account); a.status = 'Loading'; a.view.webContents.reload(); }
  else if (name === 'sendDraft') {
    const draft = service.drafts.find(d => d.id === args.id);
    if (!draft || draft.status !== 'prepared') throw new Error('This reply is no longer available to send.');
    const a = account(draft.account);
    const result = await dialog.showMessageBox(win, { type: 'question', title: 'Send prepared reply', message: `Send this reply to “${draft.chat}”?`, detail: `Account: ${a.label}\nChat ID: ${draft.chatId}\n\n${draft.text}`, buttons: ['Cancel', 'Send reply'], defaultId: 0, cancelId: 0, noLink: true });
    if (result.response === 1) await serial(() => service.sendDraft(a, draft.id, true));
  }
  else if (name === 'copyConfig') clipboard.writeText(JSON.stringify(mcpConfig(), null, 2));
  else if (name === 'copyDraft') { const d = service.drafts.find(d => d.id === args.id); if (!d) throw new Error('Draft not found'); clipboard.writeText(d.text); }
  else if (name === 'openDraftChat') {
    const d = service.drafts.find(d => d.id === args.id);
    if (!d?.chatId) throw new Error('This reply has no chat to open.');
    const a = account(d.account);
    if (selected !== a.id) { selected = a.id; saveSettings(); layout(); }
    await runtime.call(a.view.webContents, 'open_chat', { chatId: d.chatId });
  }
  else if (name === 'openWatchChat') {
    const w = service.store.data.watches.find(w => w.id === args.id);
    if (!w) throw new Error('This watch no longer exists.');
    const a = account(w.account);
    if (selected !== a.id) { selected = a.id; saveSettings(); layout(); }
    await runtime.call(a.view.webContents, 'open_chat', { chatId: w.chatId });
  }
  else if (name === 'openChat') {
    const a = account(args.account);
    if (!/^[\w.:-]+@(c\.us|s\.whatsapp\.net|g\.us|lid|newsletter)$/.test(String(args.chatId || ''))) throw new Error('Not a chat ID.');
    if (selected !== a.id) { selected = a.id; saveSettings(); layout(); }
    await runtime.call(a.view.webContents, 'open_chat', { chatId: args.chatId });
  }
  else if (name === 'openWatchOwner') {
    const w = service.store.data.watches.find(w => w.id === args.id);
    const link = w && service.watchView(w).ownerLink;
    if (!link || !/^codex:\/\/threads\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(link)) throw new Error('There is no link to that session.');
    await shell.openExternal(link);
  }
  else if (name === 'stopWatch') service.stopWatch(args.id);
  else if (name === 'hideActivity') service.hideActivity(args.kind, args.id);
  else if (name === 'dismissDraft') { service.store.data.drafts = service.drafts.filter(d => d.id !== args.id); service.saveDrafts(); }
  else throw new Error('Unknown action');
  broadcast(); return state();
}
function secureView(a) {
  const ses = session.fromPartition(`persist:${smoke ? 'smoke-' : ''}duet-${a.id}`);
  // Keep the normal Chromium identity consistent for navigation, subresources and navigator.userAgent.
  const userAgent = browserUserAgent(process.versions.chrome);
  ses.setUserAgent(userAgent);
  ses.setPermissionRequestHandler(async (wc, permission, callback, details) => {
    if (!isWhatsApp(details.requestingUrl || wc.getURL())) return callback(false);
    if (permission === 'notifications') return callback(true);
    if (permission !== 'media') return callback(false);
    try {
      const result = await dialog.showMessageBox(win, { type: 'question', message: `Allow camera/microphone for ${a.label}?`, detail: (details.mediaTypes || []).join(', '), buttons: ['Deny', 'Allow'], defaultId: 0, cancelId: 0 });
      if (result.response !== 1) return callback(false);
      if (process.platform === 'darwin') {
        const requested = details.mediaTypes?.length ? details.mediaTypes : ['audio', 'video'];
        for (const type of requested) {
          const medium = type === 'audio' ? 'microphone' : type === 'video' ? 'camera' : null;
          if (!medium || !await systemPreferences.askForMediaAccess(medium)) return callback(false);
        }
      }
      callback(true);
    } catch { callback(false); }
  });
  ses.on('will-download', (_event, item) => { item.setSaveDialogOptions({ title: `Save attachment — ${a.label}` }); });
  const view = new WebContentsView({ webPreferences: { session: ses, nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, backgroundThrottling: false } });
  a.view = view;
  // Keep the account's page active without foregrounding the app or exposing a debugging port.
  // WhatsApp defers synchronization in background/hidden pages even with timer throttling off.
  try { view.webContents.debugger.attach('1.3'); view.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {}); } catch {}
  view.setBackgroundColor('#111b21');
  view.webContents.setUserAgent(userAgent);
  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  view.webContents.on('will-navigate', (event, url) => { if (!isWhatsApp(url)) event.preventDefault(); });
  view.webContents.on('will-redirect', (event, url) => { if (!isWhatsApp(url)) event.preventDefault(); });
  view.webContents.on('context-menu', (_event, params) => {
    const template = [{ role: 'copy' }, { role: 'paste' }];
    try { const u = new URL(params.linkURL); if (['https:', 'http:'].includes(u.protocol)) template.push({ label: 'Open link in browser', click: () => shell.openExternal(u.href) }); } catch {}
    Menu.buildFromTemplate(template).popup({ window: win });
  });
  view.webContents.on('did-finish-load', () => { a.status = smoke ? 'Test fixture' : 'Ready to link'; broadcast(); });
  view.webContents.on('did-fail-load', (_e, code, desc, _url, main) => { if (main && code !== -3) { a.status = `Load failed (${code})`; broadcast(); } });
  view.webContents.on('render-process-gone', () => { a.status = 'Reload needed'; broadcast(); });
  win.contentView.addChildView(view);
  return view;
}
function loadAccount(a) { return a.view.webContents.loadURL(accountPage).catch(() => {}); }

async function addAccount() {
  const id = accountIds[accounts.length];
  if (!id) throw new Error(`Duet supports up to ${accountIds.length} accounts.`);
  const a = accountSlot(id);
  const previous = { selected, mode };
  secureView(a);
  accounts.push(a);
  selected = id;
  mode = 'single';
  try {
    saveSettings();
  } catch (error) {
    accounts.pop();
    ({ selected, mode } = previous);
    win.contentView.removeChildView(a.view);
    a.view.webContents.close();
    throw error;
  }
  layout();
  broadcast();
  await loadAccount(a);
}

async function createWindow() {
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({ title: 'Duet · WhatsApp workspace', width: Math.min(1580, workArea.width), height: Math.min(980, workArea.height), minWidth: 1120, minHeight: 680, backgroundColor: '#101718', autoHideMenuBar: true, show: !smoke && !background, skipTaskbar: background, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  // macOS relies on the Edit menu for native Command-C/V/A shortcuts.
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }
  ]) : null);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  ipcMain.handle('duet:state', event => { if (event.sender !== win.webContents) throw new Error('Forbidden'); return state(); });
  ipcMain.handle('duet:action', (event, name, args) => { if (event.sender !== win.webContents) throw new Error('Forbidden'); return localAction(name, args); });
  await win.loadFile(path.join(__dirname, 'shell.html'));
  accounts.forEach(secureView);
  service = new AgentService({ directory: dataDir, accounts, runtime, dom: evaluate, assertAccess: assertAgentAccess, changed: broadcast, notify: notifyUser });
  layout(); broadcast();
  win.on('resize', layout);
  win.on('closed', () => { accounts.forEach(a => { if (!a.view.webContents.isDestroyed()) a.view.webContents.close(); }); win = null; app.quit(); });
  if (smoke) return runSmoke();
  if (accounts.some(a => a.agentEnabled)) await configureBridge(true);
  accounts.forEach(loadAccount);
  const timer = setInterval(async () => {
    for (const a of accounts) {
      try {
        const result = await evaluate(a, 'snapshot', { maxChars: 1000 });
        a.currentChat = result.currentChat;
        a.status = ({ linked: 'Linked', 'link-required': 'Scan QR to link', 'unsupported-browser': 'Browser compatibility error', loading: 'Loading WhatsApp' })[result.status] || 'Loading WhatsApp';
        if (result.status === 'unsupported-browser' && !a.retriedCompatibility) { a.retriedCompatibility = true; a.view.webContents.reloadIgnoringCache(); }
      } catch {}
    }
    broadcast();
  }, 5000);
  timer.unref();
  const agentTimer = setInterval(() => service.poll().catch(() => {}), 2000);
  agentTimer.unref();
}
async function runSmoke() {
  let fixtureServer;
  try {
    const fixture = fs.readFileSync(path.join(__dirname, '../test/fixture.html'), 'utf8');
    fixtureServer = require('node:http').createServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(fixture); });
    await new Promise(resolve => fixtureServer.listen(0, '127.0.0.1', resolve));
    accountPage = `http://127.0.0.1:${fixtureServer.address().port}/`;
    await Promise.all(accounts.map(loadAccount));
    runtime.call = (wc, action, args = {}) => wc.executeJavaScript(`(${wppAction.toString()})(${JSON.stringify(action)},${JSON.stringify(args)})`);
    const assert = require('node:assert/strict'), a = accounts[0];
    assert.deepEqual(state().accounts.map(a => a.id), ['a']);
    await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const button = document.querySelector('#add-account');
      const observer = new MutationObserver(() => {
        if (button.disabled || !document.querySelector('[data-account="b"].selected')) return;
        clearTimeout(timeout);
        observer.disconnect();
        resolve(true);
      });
      const timeout = setTimeout(() => { observer.disconnect(); reject(new Error('The sidebar did not add account b.')); }, 5000);
      observer.observe(document.body, { attributes: true, childList: true, subtree: true });
      button.click();
    })`);
    assert.deepEqual(state().accounts.map(a => a.id), ['a', 'b']);
    assert.equal(selected, 'b');
    assert.equal(mode, 'single');
    accounts.forEach(a => { a.agentEnabled = false; a.status = 'Linked'; });
    mode = 'split'; railCollapsed = false; layout();
    await setAccountAgent('a', true);
    assert.equal(JSON.parse(fs.readFileSync(configPath)).agentEnabled[0], true);
    await assert.rejects(() => dispatch('get_messages', { account: 'b', chatId: '100@c.us' }), /disabled for this account/);
    assert.equal((await dispatch('list_chats', { account: 'a' })).chats[0].id, '100@c.us');
    const key = `smoke-${Date.now()}`;
    const sendArgs = { account: 'a', chatId: '100@c.us', text: 'Fixture only', idempotencyKey: key };
    const sent = await dispatch('send_text', sendArgs);
    assert.equal(sent.status, 'completed');
    assert.equal(sent.result.ack, 1);
    assert.equal((await dispatch('send_text', sendArgs)).replayed, true);
    assert.equal(await a.view.webContents.executeJavaScript('window.sentMessages.length'), 1);
    assert.equal(await accounts[1].view.webContents.executeJavaScript('window.sentMessages.length'), 0);
    await assert.rejects(() => dispatch('send_text', { ...sendArgs, text: 'Different' }), /different action/);
    const draft = await dispatch('prepare_draft', { account: 'a', chatId: '100@c.us', text: 'Review this fixture reply' });
    assert.equal((await dispatch('send_draft', { account: 'a', draftId: draft.draftId })).status, 'completed');
    await dispatch('send_draft', { account: 'a', draftId: draft.draftId });
    assert.equal(await a.view.webContents.executeJavaScript('window.sentMessages.length'), 2);
    assert.equal((await dispatch('get_messages', { account: 'a', chatId: '100@c.us', limit: 1 })).messages.length, 1);
    await a.view.webContents.executeJavaScript('delete window.WPP.whatsapp.msgFindSearch');
    let search = await dispatch('search_messages', { account: 'a', chatId: '100@c.us', query: 'fixture', limit: 1 });
    assert.equal(search.engine, 'history-scan');
    const found = new Set(search.messages.map(m => m.id));
    for (let i = 0; search.nextCursor && i < 8; i++) {
      search = await dispatch('search_messages', { account: 'a', chatId: '100@c.us', query: 'fixture', limit: 1, cursor: search.nextCursor });
      for (const message of search.messages) { assert.equal(found.has(message.id), false); found.add(message.id); }
    }
    assert.equal(search.eof, true); assert.equal(found.size, 3);
    const upload = path.join(dataDir, 'fixture-upload.txt'); fs.writeFileSync(upload, 'Fixture upload');
    assert.equal((await dispatch('send_file', { account: 'a', chatId: '100@c.us', filePath: upload, idempotencyKey: `${key}-file` })).status, 'completed');
    const downloaded = await dispatch('download_media', { account: 'a', messageId: 'fixture-media' });
    assert.equal(fs.readFileSync(downloaded.filePath, 'utf8'), 'fixture-media');
    const task = await dispatch('create_task', { account: 'a', title: 'Fixture follow-up', instruction: 'Read only', nextRunAt: new Date(Date.now() - 1000).toISOString() });
    await dispatch('update_task', { account: 'a', taskId: task.id, expectedVersion: task.version, updates: { checkpoint: { messageId: 'fixture-1' } } });
    await service.poll();
    assert.equal((await dispatch('get_events', { account: 'a', after: 0 })).events.some(e => e.type === 'task.due'), true);
    const cursor = service.store.data.nextEvent - 1;
    await a.view.webContents.executeJavaScript('window.fixtureReceive()');
    await service.poll();
    assert.equal((await dispatch('get_events', { account: 'a', after: cursor })).events.some(e => e.type === 'message' && e.payload.id === 'false_100@c.us_newfixture'), true);
    const latestPage = await dispatch('get_events', { account: 'a', after: 'latest' });
    assert.equal(latestPage.events.length, 0); assert.equal(latestPage.latestCursor, service.store.data.nextEvent - 1);
    await assert.rejects(() => dispatch('get_events', { account: 'a', after: latestPage.latestCursor + 1000 }), /beyond the latest/);
    const changed = await dispatch('changed_chats', { account: 'a', chatIds: ['100@c.us', '200@g.us'], after: cursor });
    assert.deepEqual(changed.changed.map(c => c.chatId), ['100@c.us']); assert.equal(changed.complete, true);
    assert.equal((await dispatch('save_contact', { account: 'a', contactId: '100@c.us', firstName: 'Fixture', dryRun: true })).capability, false);
    await a.view.webContents.executeJavaScript('window.WPP.conn.isMainReady = () => false; void 0');
    await assert.rejects(() => dispatch('list_chats', { account: 'a' }), /still downloading/);
    await a.view.webContents.executeJavaScript('window.WPP.conn.isMainReady = () => true; void 0');
    assert.equal(a.view.getBounds().height, win.getContentSize()[1]);
    const expanded = a.view.getBounds().width;
    await localAction('sidebar', { collapsed: true });
    assert.equal(a.view.getBounds().x, 64);
    assert.equal(a.view.getBounds().width, expanded + 76);
    await localAction('sidebar', { collapsed: false });
    await localAction('panel', { open: true });
    assert.equal(await win.webContents.executeJavaScript("document.querySelector('.topbar,.statusbar,.rail-note') === null"), true);
    assert.equal(await win.webContents.executeJavaScript("document.querySelector('#agent-panel input,#agent-panel select') === null"), true);
    const manualDraft = await dispatch('prepare_draft', { account:'a', chatId:'100@c.us', text:'Human-confirmed fixture reply' });
    await setAccountAgent('a', false);
    await assert.rejects(() => dispatch('send_text', { ...sendArgs, idempotencyKey: 'off' }), /disabled/);
    assert.equal(JSON.parse(fs.readFileSync(configPath)).agentEnabled[0], false);
    assert.equal((await service.sendDraft(a, manualDraft.draftId, true)).status, 'completed');
    await localAction('addAccount');
    await localAction('addAccount');
    assert.deepEqual(state().accounts.map(a => [a.id, a.agentEnabled]), [['a', false], ['b', false], ['c', false], ['d', false]]);
    assert.equal(new Set(accounts.map(a => a.view.webContents.session)).size, 4);
    assert.equal(readAccounts(dataDir).selected, 'd');
    assert.equal(await win.webContents.executeJavaScript("document.querySelector('#add-account').hidden"), true);
    await assert.rejects(() => localAction('addAccount'), /up to 4/);
    await localAction('mode', { mode: 'split' });
    assert.deepEqual(accounts.filter(a => a.view.getVisible()).map(a => a.id), ['c', 'd']);
    fs.writeFileSync(path.join(dataDir, 'smoke-result.json'), JSON.stringify({ passed: true, checks: ['one initial account', 'sidebar supports four isolated sessions', 'persistent slots and selection', 'split layout with four accounts', 'persistent kill switch', 'unrestricted authorized fixture send', 'durable idempotency', 'draft send once', 'persistent task checkpoints', 'due events', 'latest cursor and changed_chats', 'save_contact dry run', 'full-height/collapsible layout', 'reply-only drawer', 'kill switch blocks reads and writes'] }, null, 2));
    fixtureServer.close(); app.exit(0);
  } catch (error) {
    fixtureServer?.close();
    fs.writeFileSync(path.join(dataDir, 'smoke-result.json'), JSON.stringify({ passed: false, error: error.stack }, null, 2));
    app.exit(1);
  }
}
app.on('second-instance', (_event, argv) => { if (win && !argv.includes('--background')) { if (process.platform !== 'darwin') win.setSkipTaskbar(false); if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
app.on('activate', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
app.on('before-quit', () => { bridgeEnabled = false; fs.rmSync(discovery, { force: true }); });
app.whenReady().then(createWindow).catch(error => { console.error(error); app.exit(1); });
