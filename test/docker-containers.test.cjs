const assert = require('node:assert/strict');
const test = require('node:test');
const { parse, logCommand } = require('../src/ui/docker-containers.js');

const id = 'a'.repeat(64);
const container = {
  id, name: 'web,app/web', image: 'nginx:alpine', state: 'running',
  status: 'Up 2 minutes (unhealthy)', ports: '127.0.0.1:8080->80/tcp'
};

test('reads Docker snapshots and keeps the log command on the query target', () => {
  const host = "unix:///run/docker's.sock";
  const { target, rows } = parse({ exitCode: 0, output: `host:${host}\n${JSON.stringify(container)}\n` });
  assert.deepEqual(target, { kind: 'host', value: host });
  assert.equal(rows[0].name, 'web');
  assert.deepEqual(rows[0].stateLabel, ['运行中', 'success']);
  assert.deepEqual(rows[0].healthLabel, ['不健康', 'danger']);
  assert.equal(logCommand(target, id), `docker --host 'unix:///run/docker'\\''s.sock' logs --tail 100 ${id}`);
  assert.equal(logCommand({ kind: 'sudo', value: '' }, id), `sudo docker logs --tail 100 ${id}`);
  assert.throws(() => logCommand(target, 'id\nls'), /容器 ID 无效/);
  assert.throws(() => parse({ exitCode: 0, output: 'incomplete' }), /查询结果不完整/);
  assert.throws(() => parse({ exitCode: 0, output: 'sudo:\n' }), /查询目标无效/);
  assert.deepEqual(parse({ exitCode: 0, output: 'context:default\n' }).rows, []);
});

test('distinguishes Docker socket permissions, sudo password and required tty', () => {
  assert.equal(parse({ exitCode: 1, diagnostic: 'permission denied while trying to connect' }).code, 'permission');
  assert.equal(parse({ exitCode: 1, diagnostic: 'Cannot connect to the Docker daemon' }).code, 'unavailable');
  assert.equal(parse({ exitCode: 127 }).code, 'missing');
  assert.equal(parse({ exitCode: 1, diagnostic: 'sudo: a password is required' }, true).code, 'password');
  assert.match(parse({ exitCode: 1, diagnostic: 'sudo: 1 incorrect password attempt' }, true, true).error, /验证失败/);
  assert.equal(parse({ exitCode: 1, diagnostic: 'sudo: sorry, you must have a tty to run sudo' }, true).code, 'tty');
});
