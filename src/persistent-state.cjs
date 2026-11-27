const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
function fingerprint(value) { return crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex'); }
class PersistentState {
  constructor(directory) {
    this.file = path.join(directory, 'agent-state.json');
    this.data = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : { schema: 1, nextEvent: 1, events: [], tasks: [], operations: {}, drafts: [] };
    if (this.data.schema !== 1 || !Array.isArray(this.data.events) || !Array.isArray(this.data.tasks) || !this.data.operations) throw new Error('Unsupported or corrupt Duet agent state. Restore the local state before running agent actions.');
    if (!Array.isArray(this.data.watches)) this.data.watches = [];
    for (const op of Object.values(this.data.operations)) if (op.status === 'attempting') { op.status = 'uncertain'; op.error = 'Duet restarted before the outcome was recorded. Inspect WhatsApp; do not resend automatically.'; }
    this.save();
  }
  save() {
    const temporary = this.file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }
  event(account, type, payload) {
    const event = { cursor: this.data.nextEvent++, at: new Date().toISOString(), account, type, payload };
    this.data.events.push(event);
    this.data.events = this.data.events.slice(-10000);
    this.save();
    return event;
  }
  // Cursors are global and only grow, so the latest cursor is a valid position for any account.
  latestCursor() { return this.data.nextEvent - 1; }
  oldestCursor() { return this.data.events[0]?.cursor || this.data.nextEvent; }
  // Resolve a caller cursor: 'latest' means "from now on"; a cursor past the end never came from this log.
  resolveCursor(after) {
    const latest = this.latestCursor();
    if (after === 'latest') return latest;
    after = after || 0;
    if (after > latest) {
      const error = new Error(`Event cursor ${after} is beyond the latest event cursor ${latest}, so it did not come from this Duet event log (or the log was reset). Do not trust it: reconcile the task's chats with get_messages or changed_chats, then continue from after: "latest" (latestCursor ${latest}).`);
      error.code = 'cursor_ahead'; error.latestCursor = latest; throw error;
    }
    return after;
  }
  events(account, after = 0, limit = 100) {
    after = this.resolveCursor(after);
    const latest = this.latestCursor(), oldest = this.oldestCursor(), max = Math.min(500, limit);
    const records = this.data.events.filter(e => e.account === account && e.cursor > after).slice(0, max);
    const nextCursor = records.at(-1)?.cursor ?? latest;
    const hasMore = records.length === max && this.data.events.some(e => e.account === account && e.cursor > nextCursor);
    return { events: records, nextCursor, latestCursor: latest, oldestCursor: oldest, hasMore, gap: after > 0 && after < oldest - 1 };
  }
  // Every event of one account after a cursor, without page limits (for in-process scans such as changed_chats).
  eventsSince(account, after) { return this.data.events.filter(e => e.account === account && e.cursor > after); }
  eventAtOrBefore(cursor) { for (let i = this.data.events.length - 1; i >= 0; i--) if (this.data.events[i].cursor <= cursor) return this.data.events[i]; return null; }
  async operation(account, key, request, execute) {
    if (!key || typeof key !== 'string' || key.length > 160) throw new Error('A stable idempotencyKey (1–160 characters) is required for a write. Reuse the same key for the same intended action.');
    const recordKey = `${account}:${key}`, hash = fingerprint(request), previous = this.data.operations[recordKey];
    if (previous) {
      if (previous.hash !== hash) throw new Error('This idempotency key belongs to a different action. No action attempted.');
      return { ...previous, replayed: true };
    }
    const record = { account, key, hash, tool: request.tool, status: 'attempting', at: new Date().toISOString() };
    this.data.operations[recordKey] = record;
    this.save(); // Persist before any remote effect. Uncertain operations are never automatically repeated.
    try { record.result = await execute(); record.status = 'completed'; }
    catch (error) { record.status = 'uncertain'; record.error = error.message; }
    this.save();
    return { ...record, replayed: false };
  }
  createTask(account, input) {
    const task = { id: crypto.randomUUID(), account, title: input.title, instruction: input.instruction, status: 'active', checkpoint: input.checkpoint || {}, nextRunAt: input.nextRunAt || null, created: new Date().toISOString(), updated: new Date().toISOString(), version: 1 };
    this.data.tasks.push(task); this.save(); return task;
  }
  updateTask(account, id, version, updates) {
    const task = this.data.tasks.find(t => t.id === id && t.account === account);
    if (!task) throw new Error('Task not found in this account.');
    if (task.version !== version) throw new Error(`Task changed. Read it again and merge your checkpoint (current version ${task.version}).`);
    for (const field of ['title', 'instruction', 'status', 'checkpoint', 'nextRunAt', 'notes']) if (Object.hasOwn(updates, field)) task[field] = updates[field];
    task.version++; task.updated = new Date().toISOString(); delete task.dueNotifiedFor;
    this.save(); return task;
  }
  tickTasks(isEnabled, now = Date.now()) {
    for (const task of this.data.tasks) if (isEnabled(task.account) && task.status === 'active' && task.nextRunAt && Date.parse(task.nextRunAt) <= now && task.dueNotifiedFor !== task.nextRunAt) {
      task.dueNotifiedFor = task.nextRunAt;
      this.event(task.account, 'task.due', { taskId: task.id, title: task.title, nextRunAt: task.nextRunAt });
    }
  }
}
module.exports = { PersistentState, fingerprint };
