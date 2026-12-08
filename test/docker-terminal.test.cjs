const assert = require('node:assert/strict');
const test = require('node:test');
const { Terminal } = require('@xterm/xterm');
const { visibleRanges } = require('../src/ui/docker-terminal.js');

const header = ['CONTAINER ID', 'IMAGE', 'COMMAND', 'CREATED', 'STATUS', 'PORTS', 'NAMES'];

function table(rows) {
  const lines = [header, ...rows];
  const widths = header.map((_, column) => Math.max(...lines.map(row => [...row[column]].length)) + 3);
  return lines.map(row => row.map((text, index) =>
    index === row.length - 1 ? text : text + ' '.repeat(widths[index] - [...text].length)).join('')).join('\r\n');
}

function highlights(terminal) {
  const buffer = terminal.buffer.active;
  return visibleRanges(buffer, terminal.cols, terminal.rows).reduce((byColor, range) => {
    const text = buffer.getLine(range.row).translateToString(false, range.x, range.x + range.width);
    byColor[range.color] = (byColor[range.color] || '') + text;
    return byColor;
  }, {});
}

test('Docker table highlights follow wrapped columns, preserve ANSI and ignore unrelated output', async () => {
  const terminal = new Terminal({ allowProposedApi: true, cols: 36, rows: 24 });
  const rows = [
    ['ca5534a51dd0', 'registry.example/web:2', '"echo 中文𐐁"', '2 hours ago', 'Up 2 hours (healthy)', '127.0.0.1:8080->80/tcp', 'web-worker'],
    ['9ca9747b2331', 'redis:8', '"redis-server"', '2 hours ago', 'Exited (0) 2 minutes ago', '', 'cache'],
    ['0abc0abc0abc', 'db:latest', '"/bin/start"', '4 hours ago', 'Up 4 hours (unhealthy)', '3306/tcp', 'database']
  ];
  const output = table(rows).replace('redis:8', '\x1b[31mredis:8\x1b[0m');
  await new Promise(resolve => terminal.write(`${output}\r\n$ printf unrelated\r\n${output.split('\r\n')[1].replace('web-worker', 'fake-worker')}`, resolve));
  for (const cols of [36, 80, 120]) {
    terminal.resize(cols, 24);
    const rendered = highlights(terminal);
    assert.match(rendered.blue, /^CONTAINER ID +IMAGE/);
    assert.equal(rendered.cyan, 'registry.example/web:2db:latest');
    assert.equal(rendered.green, 'Up 2 hours (healthy)');
    assert.equal(rendered.brightBlack, 'Exited (0) 2 minutes ago');
    assert.equal(rendered.red, 'Up 4 hours (unhealthy)');
    assert.equal(rendered.magenta, 'web-workercachedatabase');
  }
  terminal.dispose();
});

test('Docker rows remain recognizable when scrolling below the table header', async () => {
  const terminal = new Terminal({ allowProposedApi: true, cols: 120, rows: 4 });
  const rows = Array.from({ length: 9 }, (_, index) =>
    [String(index).padStart(12, '0'), 'nginx:alpine', '"/bin/start"', '1 hour ago', 'Restarting (1) 3 seconds ago', '', `web-${index}`]);
  await new Promise(resolve => terminal.write(`${table(rows)}\r\n$ `, resolve));
  assert.equal(highlights(terminal).magenta, 'web-6web-7web-8');
  assert.match(highlights(terminal).yellow, /Restarting/);
  terminal.scrollToTop();
  assert.match(highlights(terminal).blue, /^CONTAINER ID/);
  assert.equal(highlights(terminal).magenta, 'web-0web-1web-2');
  terminal.dispose();
});
