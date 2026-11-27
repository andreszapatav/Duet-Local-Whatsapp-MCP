const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PersistentState } = require('../src/persistent-state.cjs');
test('writes remain idempotent after restart, and key collisions cannot change the action', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duet-state-'));
  try {
    let state = new PersistentState(dir), calls = 0;
    const request = { tool: 'send_text', args: { chatId: '100@c.us', text: 'Fixture' } };
    const sent = await state.operation('a', 'job-1-reply', request, async () => { calls++; return { messageId: 'true_100@c.us_1', ack: 1 }; });
    assert.equal(sent.status, 'completed');
    state = new PersistentState(dir);
    assert.equal((await state.operation('a', 'job-1-reply', request, async () => calls++)).replayed, true);
    assert.equal(calls, 1);
    await assert.rejects(() => state.operation('a', 'job-1-reply', { ...request, args: { text: 'Changed' } }, async () => {}), /different action/);
    await state.operation('a', 'uncertain', request, async () => { calls++; throw new Error('Network lost after dispatch'); });
    state = new PersistentState(dir);
    assert.equal((await state.operation('a', 'uncertain', request, async () => calls++)).status, 'uncertain');
    assert.equal(calls, 2);
  } finally { fs.rmSync(dir, { recursive: true }); }
});
test('interrupted writes become uncertain and checkpoints reject stale versions', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duet-task-'));
  try {
    let state = new PersistentState(dir);
    state.data.operations.interrupted = { status: 'attempting' }; state.save();
    const task = state.createTask('b', { title: 'Monitor fixture', instruction: 'Read only', nextRunAt: new Date(1000).toISOString() });
    const original = task.version;
    state.updateTask('b', task.id, original, { checkpoint: { cursor: 123, processedMessageIds: ['fixture'] } });
    assert.throws(() => state.updateTask('b', task.id, original, { checkpoint: {} }), /Task changed/);
    assert.throws(() => state.updateTask('a', task.id, task.version, {}), /not found/);
    state = new PersistentState(dir);
    assert.equal(state.data.operations.interrupted.status, 'uncertain');
    assert.equal(state.data.tasks[0].checkpoint.cursor, 123);
    state.tickTasks(() => false, 2000); assert.equal(state.data.events.length, 0);
    state.tickTasks(() => true, 2000); state.tickTasks(() => true, 3000);
    assert.equal(state.events('b').events.length, 1);
    assert.equal(state.events('a').events.length, 0);
  } finally { fs.rmSync(dir, { recursive: true }); }
});
