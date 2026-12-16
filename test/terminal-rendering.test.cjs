const assert = require('node:assert/strict');
const test = require('node:test');
const createRendering = require('../src/ui/terminal-rendering.js');

test('a resize cannot overtake an unparsed SSH frame or a following frame', async () => {
  const parsed = [];
  const callbacks = [];
  let rows = 30;
  const rendering = createRendering({
    write(data, done) { callbacks.push(() => { parsed.push([data, rows]); done(); }); }
  }, () => { rows = 28; });
  rendering.write('old Vim frame');
  const fitted = rendering.fit();
  rendering.write('resized Vim frame');
  assert.equal(rows, 30);
  callbacks.shift()();
  await fitted;
  callbacks.shift()();
  assert.deepEqual(parsed, [['old Vim frame', 30], ['resized Vim frame', 28]]);
});

test('closing a terminal releases queued output acknowledgements and pending fits', async () => {
  let finishWrite;
  let acknowledgements = 0;
  let fits = 0;
  const rendering = createRendering({ write(_data, done) { finishWrite = done; } }, () => fits++);
  rendering.write('pending', () => acknowledgements++);
  const fitted = rendering.fit();
  rendering.write('queued', () => acknowledgements++);
  rendering.dispose();
  await fitted;
  finishWrite();
  assert.equal(acknowledgements, 2);
  assert.equal(fits, 0);
});

test('clear decides whether to retain the input row between parsed SSH frames', () => {
  const calls = [], pending = [];
  let atPrompt = false;
  const terminal = {
    buffer: { active: { type: 'normal', cursorY: 12, baseY: 3, getLine: () => ({ isWrapped: false }) } },
    modes: { mouseTrackingMode: 'none' },
    write(data, done) { calls.push(data); pending.push(done); },
    clearSelection() { calls.push('deselect'); },
    clear() { calls.push('keep row'); }
  };
  const rendering = createRendering(terminal);
  rendering.write('-bash-4.2# ', () => { atPrompt = true; });
  rendering.clear(() => calls.push('cleared'), () => atPrompt);
  rendering.write('ls');
  assert.deepEqual(calls, ['-bash-4.2# ']);
  pending.shift()();
  assert.deepEqual(calls, ['-bash-4.2# ', 'deselect', 'keep row', 'cleared', 'ls']);
  pending.shift()();
  rendering.clear(undefined, () => false);
  assert.equal(calls.at(-1), '\x1b[2J\x1b[3J\x1b[H');
  pending.shift()();
  terminal.buffer.active.type = 'alternate';
  const count = calls.length;
  rendering.clear(undefined, () => true);
  terminal.buffer.active.type = 'normal';
  terminal.modes.mouseTrackingMode = 'vt200';
  rendering.clear(undefined, () => true);
  assert.equal(calls.length, count);
});
