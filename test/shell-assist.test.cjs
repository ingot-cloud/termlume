const test = require('node:test');
const assert = require('node:assert/strict');
const { Terminal } = require('@xterm/xterm');
const createShellAssist = require('../src/ui/shell-assist.js');
const createRendering = require('../src/ui/terminal-rendering.js');

const prompt = '[root@localhost smart]# ';
function fixture(t, cols = 100) {
  const terminal = new Terminal({ allowProposedApi: true, cols, rows: 6 });
  const prefs = { smartPromptNewline:true, commandSuggestions:true };
  const shell = createShellAssist(terminal, () => prefs, () => true);
  const renderer = createRendering(terminal, () => {}, shell);
  const inputs = [];
  terminal.onData(data => { inputs.push(data); shell.input(data); });
  const write = data => new Promise(done => renderer.write(Buffer.from(data), done));
  const input = data => terminal.input(data, true);
  const type = async data => { input(data); await write(data); };
  const run = async command => { await type(command); input('\r'); };
  const rows = () => {
    const b = terminal.buffer.active;
    return Array.from({length: b.baseY + b.cursorY + 1}, (_, i) => b.getLine(i).translateToString(true));
  };
  t.after(() => { renderer.dispose(); shell.reset(); terminal.dispose(); });
  return { terminal, prefs, shell, inputs, write, input, type, run, rows };
}

test('issue 6: only the repeated Bash prompt moves, including split, colored SSH output', async t => {
  const { terminal, inputs, write, run, rows } = fixture(t);
  const colored = '\x1b[1;32m' + prompt + '\x1b[0m';
  await write(colored);
  await run('curl ifconfig.me');
  for (const part of ['\r', '\n192.0.', '2.1\x1b[1;', '32m[root@', 'localhost smart]', '# ', '\x1b[0m']) await write(part);
  assert.deepEqual(rows(), [prompt + 'curl ifconfig.me', '192.0.2.1', prompt]);
  assert.deepEqual(inputs, ['curl ifconfig.me', '\r']);
  const b = terminal.buffer.active;
  assert.equal(b.cursorX, prompt.length);
  assert.equal(b.getLine(2).getCell(0).getFgColor(), 2);
  assert.ok(b.getLine(2).getCell(0).isBold());
  await run('echo done');
  await write('\r\ndone\r\n' + colored);
  assert.deepEqual(rows().slice(-3), [prompt + 'echo done', 'done', prompt]);
});

test('explicit prompt boundaries handle a changing prompt and ignore nonprinting escape sequences', async t => {
  const { write, run, rows, terminal, inputs } = fixture(t);
  const start = '\x1b]133;A\x07', end = '\x1b]133;B\x07';
  let titles = 0;
  terminal.onTitleChange(() => titles++);
  await write(start + 'dev ❯ ' + end);
  await run('printf abc');
  await write('\r\nabc\x1b]133;D;0\x07' + start + '\x1b]0;new title\x07prod ❯ ' + end);
  assert.deepEqual(rows(), ['dev ❯ printf abc', 'abc', 'prod ❯ ']);
  assert.equal(titles, 1);
  assert.equal(inputs.length, 2);
});

test('bare punctuation and unrelated output cannot trigger a newline, including with paste mode', async t => {
  const { write, run, rows } = fixture(t);
  await write('$ ');
  await run('printf price');
  await write('\r\ncost $ ');
  assert.equal(rows().at(-1), 'cost $ ');
  await write('\r\n\x1b[?2004h' + prompt);
  await run('echo log');
  await write('\r\n\x1b[?2004l\rlog ' + prompt);
  assert.equal(rows().at(-1), 'log ' + prompt);
  await write('\r\nresponse\x1b[?2004h' + prompt);
  assert.deepEqual(rows().slice(-2), ['response', prompt]);
});

test('progress, alternate screen, mouse programs, wrapped lines and disabled preferences stay intact', async t => {
  const { write, run, rows, prefs, shell, input } = fixture(t, 40);
  await write(prompt);
  await run('download');
  await write('\r\n20%\r80%\r100%\r\n' + prompt);
  assert.deepEqual(rows().slice(-2), ['100%', prompt]);
  await run('vim');
  await write('\r\n\x1b[?1049h\x1b[Htext' + prompt);
  assert.equal(rows().at(-1), 'text' + prompt);
  input('do');
  assert.equal(shell.suggestion(), undefined);
  await write('\x1b[?1049l\r\n' + prompt);
  await run('top');
  await write('\r\n\x1b[?1000hon' + prompt);
  assert.equal(rows().at(-1), 'on' + prompt);
  await write('\x1b[?1000l\r\n' + prompt);
  await run('printf');
  await write('\r\n' + '1'.repeat(20) + prompt);
  assert.equal(rows().slice(-2).join(''), '1'.repeat(20) + prompt);
  await write('\r\n' + prompt);
  prefs.smartPromptNewline = false;
  await run('printf ok');
  await write('\r\nok' + prompt);
  assert.equal(rows().at(-1), 'ok' + prompt);
});

test('suggestions follow visible echo, prefer this session, and retire on reset or disabled settings', async t => {
  const { shell, write, input, run, prefs, inputs } = fixture(t);
  await write(prompt);
  await run('docker logs web');
  await write('\r\nok\r\n' + prompt);
  input('do');
  assert.equal(shell.suggestion(), undefined);
  await write('do');
  assert.equal(shell.suggestion(), 'cker logs web');
  prefs.commandSuggestions = false;
  assert.equal(shell.suggestion(), undefined);
  prefs.commandSuggestions = true;
  input('\x1b[D');
  assert.equal(shell.suggestion(), undefined);
  assert.deepEqual(inputs, ['docker logs web','\r','do','\x1b[D']);
  shell.reset();
  await write('\r\n' + prompt);
  input('do');
  await write('do');
  assert.equal(shell.suggestion(), 'cker ps');
});

test('dismissing a suggestion lasts until editing resumes, without sending keys or forgetting history', async t => {
  const { shell, write, run, type, inputs } = fixture(t);
  await write(prompt);
  await run('docker logs web');
  await write('\r\n' + prompt);
  await type('do');
  assert.equal(shell.suggestion(), 'cker logs web');
  shell.dismiss();
  await write('\x1b[0m');
  assert.equal(shell.suggestion(), undefined);
  await type('c');
  assert.equal(shell.suggestion(), 'ker logs web');
  assert.deepEqual(inputs, ['docker logs web', '\r', 'do', 'c']);
});

test('password prompts, secret arguments, hidden echo and commands with operators are not suggested', async t => {
  const { shell, write, run, type, input } = fixture(t);
  await write('Password: ');
  await type('do');
  assert.equal(shell.suggestion(), undefined);
  input('\r');
  for (const command of ['custom --token abc', 'custom;uname', 'custom --password foo', ' custom private']) {
    await write('\r\n' + prompt);
    await run(command);
  }
  await write('\r\n' + prompt);
  input('custom hidden');
  await write('\x1b[8mcustom hidden\x1b[0m');
  input('\r');
  await write('\r\n' + prompt);
  input('custom not-echoed');
  input('\r');
  await write('\r\n' + prompt);
  await type('cus');
  assert.equal(shell.suggestion(), undefined);
});

test('a delayed echo is usable after Enter but never leaks to another session or after clearing', async t => {
  const first = fixture(t), second = fixture(t);
  await first.write(prompt);
  first.input('custom status');
  first.input('\r');
  await first.write('custom status\r\n' + prompt);
  await first.type('cus');
  assert.equal(first.shell.suggestion(), 'tom status');
  await second.write(prompt);
  await second.type('cus');
  assert.equal(second.shell.suggestion(), undefined);
  first.terminal.clear();
  first.shell.reset();
  await first.write('\r\n' + prompt);
  await first.type('cus');
  assert.equal(first.shell.suggestion(), undefined);
});

test('bracketed paste, color, wide output and scrollback preserve a single prompt and normal editing', async t => {
  const { terminal, shell, write, input, rows, type } = fixture(t);
  const ps1 = '\x1b[?2004h\x1b[38;2;44;122;255m' + prompt + '\x1b[0m';
  await write('old\r\n'.repeat(10) + ps1);
  input('\x1b[200~custom status\x1b[201~');
  await write('custom status');
  input('\r');
  await write('\r\n\x1b[?2004l\r测试' + ps1);
  assert.deepEqual(rows().slice(-2), ['测试', prompt]);
  const b = terminal.buffer.active;
  assert.equal(b.getLine(b.baseY + b.cursorY).getCell(0).getFgColor(), 0x2c7aff);
  await type('cus');
  assert.equal(shell.suggestion(), 'tom status');
  input('\t');
  assert.equal(shell.suggestion(), undefined);
});
